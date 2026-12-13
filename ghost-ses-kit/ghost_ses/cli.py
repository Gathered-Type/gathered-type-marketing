"""Small, explicit setup flow. Dry run by default; secrets never go to stdout."""

import argparse
import json
from importlib.resources import files as resource_files
from pathlib import Path
import sys
import boto3
from botocore.exceptions import BotoCoreError, ClientError
from . import __version__
from .aws import ensure_credentials, ensure_stack, readiness
from .config import Config
from .infrastructure import template, template_json
from .private import PrivateFiles
from .render import prepare_bridge, render, source_archive


def parser():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--version", action="version", version=__version__)
    sub = p.add_subparsers(dest="command", required=True)
    setup = sub.add_parser(
        "setup",
        help="Check SES and prepare an installation; --apply creates AWS resources",
    )
    for flag in ("region", "domain", "sender"):
        setup.add_argument("--" + flag, required=True)
    setup.add_argument("--name", default="Newsletter")
    setup.add_argument("--stack", default="")
    setup.add_argument("--ghost-service", default="ghost")
    setup.add_argument("--profile")
    setup.add_argument("--output", type=Path, default=Path("ghost-ses-instance"))
    setup.add_argument(
        "--source-archive",
        type=Path,
        help="Use a checksum-verified bundled upstream source archive",
    )
    setup.add_argument("--apply", action="store_true")
    setup.add_argument("--timeout", type=int, default=900)
    doctor = sub.add_parser(
        "doctor", help="Check SES readiness without sending mail or changing AWS"
    )
    doctor.add_argument("--instance", type=Path, default=Path("ghost-ses-instance"))
    doctor.add_argument(
        "--profile",
        help="Use an operator profile instead of the saved runtime credential",
    )
    test = sub.add_parser(
        "test", help="Send one SES v2 test to the AWS mailbox simulator only"
    )
    test.add_argument("--instance", type=Path, default=Path("ghost-ses-instance"))
    render_cmd = sub.add_parser(
        "render",
        help="Regenerate private deployment files after moving an instance directory",
    )
    render_cmd.add_argument("--instance", type=Path, default=Path("ghost-ses-instance"))
    sub.add_parser(
        "compatibility-script",
        help="Print a no-network native Ghost SES v2 compatibility check",
    )
    sub.add_parser("template", help="Print the credential-free CloudFormation template")
    return p


def run(args, session_factory=boto3.Session, out=print):
    if args.command == "compatibility-script":
        out(resource_files("ghost_ses").joinpath("data", "check-ghost.cjs").read_text())
        return 0
    if args.command == "template":
        out(json.dumps(template(), indent=2))
        return 0
    if args.command in {"doctor", "test", "render"}:
        if not args.instance.exists():
            raise ValueError("No instance directory found. Run setup first.")
        files = PrivateFiles(args.instance)
        config_data = files.read("config.json")
        if not config_data:
            raise ValueError("No instance configuration found. Run setup first.")
        config = Config(**config_data)
        saved = files.read("runtime.private.json")
        if args.command == "render":
            if not saved:
                raise ValueError("Complete setup before rendering deployment files.")
            outputs = files.read("resources.json")
            if not outputs:
                raise ValueError(
                    "Saved AWS resource metadata is missing. Rerun setup to recover it."
                )
            previous_check = files.read("readiness.json") or {}
            with files.lock():
                render(
                    files,
                    config,
                    saved,
                    outputs,
                    max_rate=previous_check.get("quota", {}).get("MaxSendRate", 1),
                )
            out("Private deployment files regenerated for: " + str(files.path))
            return 0
        if getattr(args, "profile", None):
            session = session_factory(
                profile_name=args.profile, region_name=config.region
            )
        elif saved:
            session = session_factory(
                aws_access_key_id=saved["accessKeyId"],
                aws_secret_access_key=saved["secretAccessKey"],
                region_name=config.region,
            )
        else:
            session = session_factory(region_name=config.region)
        identity = session.client("sts").get_caller_identity()
        if saved and identity["Account"] != saved["account"]:
            raise ValueError(
                "The selected AWS credentials belong to a different account from this instance."
            )
        result = readiness(session, config)
        result["account"] = identity["Account"]
        if args.command == "test":
            if not saved:
                raise ValueError("Complete setup before sending a simulator test.")
            if (
                not result["checks"]["domainVerified"]
                or not result["checks"]["sendingEnabled"]
            ):
                raise ValueError(
                    "SES sending and the sender identity must be ready before a simulator test."
                )
            response = session.client("sesv2", region_name=config.region).send_email(
                FromEmailAddress=config.sender,
                Destination={"ToAddresses": ["success@simulator.amazonses.com"]},
                Content={
                    "Simple": {
                        "Subject": {
                            "Data": "Gathered Type SES Bridge simulator test",
                            "Charset": "UTF-8",
                        },
                        "Body": {
                            "Text": {
                                "Data": "SES API v2 structured-message test. No customer recipient.",
                                "Charset": "UTF-8",
                            },
                            "Html": {
                                "Data": "<p>SES API v2 structured-message test. No customer recipient.</p>",
                                "Charset": "UTF-8",
                            },
                        },
                    }
                },
            )
            out(
                json.dumps(
                    {
                        "accepted": True,
                        "messageId": response["MessageId"],
                        "recipient": "AWS mailbox simulator",
                        "transport": "SES API v2",
                    }
                )
            )
            return 0
        out(json.dumps(result, indent=2))
        return 0 if result["ready"] else 2
    config = Config(
        args.region, args.domain, args.sender, args.name, args.stack, args.ghost_service
    )
    session = session_factory(profile_name=args.profile, region_name=config.region)
    if config.region not in session.get_available_regions("sesv2"):
        raise ValueError(
            "This SDK has no SES endpoint for the selected region. Update the SDK or choose a supported SES region."
        )
    check = readiness(session, config)
    out(
        json.dumps(
            {
                "preflight": check,
                "stack": config.stack,
                "awsResources": len(template()["Resources"]),
                "apply": args.apply,
            },
            indent=2,
        )
    )
    if not check["ready"]:
        out(
            "Complete the failed SES prerequisites in the selected region. Domain/DKIM DNS verification and production approval are not bypassed."
        )
        return 2
    if not args.apply:
        out(
            "Read-only check complete. Add --apply to create the stack and generate private Ghost configuration."
        )
        return 0
    if args.timeout < 5 or args.timeout > 3600:
        raise ValueError("Timeout must be between 5 and 3600 seconds.")
    # Download/verify source before creating AWS resources or any access key.
    cached = args.source_archive
    if not cached:
        bundled = (
            Path(__file__).resolve().parent.parent
            / "vendor"
            / "mailgun-ses-proxy.tar.gz"
        )
        cached = bundled if bundled.exists() else None
    archive = source_archive(cached)
    files = PrivateFiles(args.output)
    with files.lock():
        previous = files.read("config.json")
        if previous and previous != config.public():
            raise ValueError(
                "Instance configuration differs. Use the existing options or a new private directory and stack name."
            )
        account = session.client("sts").get_caller_identity()["Account"]
        if (
            files.read("runtime.private.json")
            and files.read("runtime.private.json")["account"] != account
        ):
            raise ValueError("Saved runtime belongs to a different AWS account.")
        files.json("config.json", config.public())
        files.write("cloudformation.json", template_json() + "\n")
        stack = ensure_stack(session, config, log=out, timeout=args.timeout)
        runtime, outputs = ensure_credentials(session, files, config, stack, account)
        prepare_bridge(files, archive)
        render(
            files,
            config,
            runtime,
            outputs,
            max_rate=check["quota"].get("MaxSendRate", 1),
        )
        files.json("readiness.json", check)
    out(
        "Ready. Private configuration and the bridge build context are in: "
        + str(files.path)
    )
    out(
        "Merge ghost.override.yaml with your existing Docker Compose file; validate the merged configuration before starting it."
    )
    out(
        "No Ghost container was restarted, no customer email was sent, and no existing mail configuration was changed."
    )
    return 0


def main(argv=None):
    args = parser().parse_args(argv)
    try:
        return run(args)
    except ClientError as error:
        code = error.response.get("Error", {}).get("Code", "AwsError")
        operation = error.operation_name
        print(
            f"AWS {operation}: {code}. No credential values are displayed.",
            file=sys.stderr,
        )
        if code in {"AccessDenied", "AccessDeniedException", "UnauthorizedOperation"}:
            print(
                "Use an authorized setup profile for CloudFormation/IAM provisioning. Readiness needs ses:GetAccount and ses:GetEmailIdentity; the runtime key has no provisioning permission.",
                file=sys.stderr,
            )
        return 1
    except (BotoCoreError, OSError, ValueError) as error:
        # Do not echo SDK/network diagnostics containing connection parameters.
        if isinstance(error, ValueError):
            print(str(error), file=sys.stderr)
        else:
            print(
                type(error).__name__
                + ": operation failed; check AWS credentials, network/TLS and private file permissions.",
                file=sys.stderr,
            )
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
