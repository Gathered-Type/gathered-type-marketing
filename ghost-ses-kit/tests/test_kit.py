from datetime import datetime, timezone
import io
import json
from pathlib import Path
import stat
import tempfile
import unittest
from unittest.mock import patch

import boto3
from botocore.stub import Stubber
from botocore.exceptions import ClientError
from ghost_ses.aws import ensure_credentials, ensure_stack, readiness, OWNER_TAG
from ghost_ses.cli import parser, run, main
from ghost_ses.config import Config
from ghost_ses.infrastructure import template, template_json
from ghost_ses.private import PrivateFiles
from ghost_ses.render import render, source_archive

ACCOUNT = "123456789012"
CONFIG = Config("eu-west-1", "example.com", "news@example.com")
USER = CONFIG.stack + "-eu-west-1-runtime"
ARN = "arn:aws:iam::" + ACCOUNT + ":user/" + USER
STACK_ID = (
    "arn:aws:cloudformation:eu-west-1:"
    + ACCOUNT
    + ":stack/"
    + CONFIG.stack
    + "/test-stack-id"
)
KEY = "AKIATEST000000000000"
DATE = datetime(2026, 1, 1, tzinfo=timezone.utc)
RUNTIME = {
    "config": CONFIG.public(),
    "account": ACCOUNT,
    "stackId": STACK_ID,
    "accessKeyId": KEY,
    "secretAccessKey": "synthetic-secret-not-valid-at-aws",
    "bridgeApiKey": "a" * 64,
    "dashboardSecret": "b" * 96,
    "databasePassword": "c" * 64,
    "databaseRootPassword": "d" * 64,
}
OUTPUTS = {
    "RuntimeUser": USER,
    "RuntimeUserArn": ARN,
    "ConfigurationSet": CONFIG.stack,
    "SendQueueUrl": "https://sqs.eu-west-1.amazonaws.com/" + ACCOUNT + "/send",
    "EventsQueueUrl": "https://sqs.eu-west-1.amazonaws.com/" + ACCOUNT + "/events",
}
READY_ACCOUNT = {
    "ProductionAccessEnabled": True,
    "SendingEnabled": True,
    "SendQuota": {"Max24HourSend": 50000.0, "MaxSendRate": 1.0, "SentLast24Hours": 0.0},
}
READY_IDENTITY = {
    "VerifiedForSendingStatus": True,
    "DkimAttributes": {
        "Status": "SUCCESS",
        "SigningEnabled": True,
        "Tokens": ["syntheticdkim"],
    },
}


def stack(status="CREATE_COMPLETE"):
    return {
        "StackId": STACK_ID,
        "StackName": CONFIG.stack,
        "CreationTime": DATE,
        "StackStatus": status,
        "Tags": [OWNER_TAG],
        "Parameters": [
            {"ParameterKey": "Domain", "ParameterValue": CONFIG.domain},
        ],
        "Outputs": [{"OutputKey": k, "OutputValue": v} for k, v in OUTPUTS.items()],
    }


def client(service):
    return boto3.client(
        service,
        region_name="eu-west-1",
        aws_access_key_id=KEY,
        aws_secret_access_key="synthetic-secret-not-valid-at-aws",
    )


class Session:
    def __init__(self, **clients):
        self.clients = clients
        self.requested = []

    def client(self, name, **kwargs):
        self.requested.append(name)
        return self.clients[name]

    def get_available_regions(self, service):
        return ["eu-west-1"]


class Inputs(unittest.TestCase):
    def test_invalid_domains_senders_regions_and_header_injection_are_rejected(self):
        for changes in [
            {"domain": "https://example.com"},
            {"domain": "EXAMPLE.com"},
            {"domain": "a..com"},
            {"sender": "other@outside.example"},
            {"sender": "Display <news@example.com>"},
            {"sender": "news@example.com\r\nBcc: reader@example.invalid"},
            {"name": "Name\nBcc"},
            {"region": "cn-north-1"},
            {"region": "https://evil.test"},
            {"stack": "../escape"},
            {"ghost_service": "ghost-ses-db"},
        ]:
            values = CONFIG.public() | changes
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                Config(**values)

    def test_subdomains_and_khmer_sender_names_are_supported(self):
        c = Config("ap-southeast-1", "example.com", "news@mail.example.com", "ព័ត៌មានថ្មី")
        self.assertEqual(c.name, "ព័ត៌មានថ្មី")
        self.assertLessEqual(len(c.stack), 32)


class Security(unittest.TestCase):
    def test_credentials_are_never_cloudformation_outputs_and_runtime_cannot_provision(
        self,
    ):
        t = template()
        self.assertNotIn("AWS::IAM::AccessKey", json.dumps(t))
        self.assertNotIn("secret", json.dumps(t["Outputs"]).lower())
        statements = t["Resources"]["RuntimeUser"]["Properties"]["Policies"][0][
            "PolicyDocument"
        ]["Statement"]
        actions = [a for s in statements for a in s["Action"]]
        self.assertIn("ses:SendEmail", actions)
        # Native Nodemailer SES v2 uses SendEmailCommand with Content.Raw;
        # AWS requires SendRawEmail permission for this payload, not SMTP.
        self.assertIn("ses:SendRawEmail", actions)
        self.assertFalse(
            any(a.startswith(("iam:", "cloudformation:", "sns:")) for a in actions)
        )
        sends = next(s for s in statements if s["Sid"] == "NewsletterSend")
        self.assertEqual(
            sends["Condition"]["StringLike"]["ses:FromAddress"],
            [{"Fn::Sub": "*@${Domain}"}, {"Fn::Sub": "*@*.${Domain}"}],
        )
        self.assertNotEqual(sends["Resource"], "*")
        topic = t["Resources"]["TopicPolicy"]["Properties"]["PolicyDocument"][
            "Statement"
        ][0]
        self.assertEqual(topic["Action"], "sns:Publish")
        self.assertIn("AWS:SourceAccount", topic["Condition"]["StringEquals"])
        self.assertFalse(
            t["Resources"]["Subscription"]["Properties"]["RawMessageDelivery"]
        )

    def test_private_atomic_files_permissions_symlinks_and_lock(self):
        with tempfile.TemporaryDirectory() as parent:
            files = PrivateFiles(Path(parent) / "instance")
            files.json("runtime.private.json", RUNTIME)
            self.assertEqual(
                stat.S_IMODE((files.path / "runtime.private.json").stat().st_mode),
                0o600,
            )
            self.assertEqual(files.read("runtime.private.json"), RUNTIME)
            (files.path / "linked").symlink_to(Path(parent) / "outside")
            with self.assertRaises(ValueError):
                files.write("linked", "secret")
            with self.assertRaises(ValueError):
                files.write("../outside", "secret")
            with files.lock():
                with self.assertRaises(ValueError):
                    with PrivateFiles(files.path).lock():
                        pass
            with patch(
                "ghost_ses.private.os.replace", side_effect=OSError("disk failure")
            ):
                with self.assertRaises(OSError):
                    files.json("runtime.private.json", {})
            self.assertEqual(files.read("runtime.private.json"), RUNTIME)

    def test_shared_directory_is_refused_without_changing_its_permissions(self):
        with tempfile.TemporaryDirectory() as parent:
            p = Path(parent) / "shared"
            p.mkdir(mode=0o755)
            with self.assertRaises(ValueError):
                PrivateFiles(p)
            self.assertEqual(stat.S_IMODE(p.stat().st_mode), 0o755)

    def test_tampered_proxy_source_is_rejected(self):
        with tempfile.TemporaryDirectory() as parent:
            p = Path(parent) / "bad.tar.gz"
            p.write_bytes(b"not the audited source")
            with self.assertRaises(ValueError):
                source_archive(p)


class AwsContracts(unittest.TestCase):
    def test_ses_readiness_and_missing_identity(self):
        ses = client("sesv2")
        with Stubber(ses) as stub:
            stub.add_response("get_account", READY_ACCOUNT, {})
            stub.add_response(
                "get_email_identity", READY_IDENTITY, {"EmailIdentity": "example.com"}
            )
            self.assertTrue(readiness(Session(sesv2=ses), CONFIG)["ready"])
            stub.add_response(
                "get_account", READY_ACCOUNT | {"ProductionAccessEnabled": False}, {}
            )
            stub.add_client_error(
                "get_email_identity",
                "NotFoundException",
                expected_params={"EmailIdentity": "example.com"},
            )
            result = readiness(Session(sesv2=ses), CONFIG)
            self.assertFalse(result["ready"])
            self.assertFalse(result["checks"]["domainVerified"])

    def test_create_stack_sends_exact_validated_template_and_named_iam_acknowledgement(
        self,
    ):
        cf = client("cloudformation")
        with Stubber(cf) as stub:
            stub.add_client_error(
                "describe_stacks",
                "ValidationError",
                "Stack does not exist",
                expected_params={"StackName": CONFIG.stack},
            )
            stub.add_response(
                "create_stack",
                {"StackId": STACK_ID},
                {
                    "StackName": CONFIG.stack,
                    "TemplateBody": template_json(),
                    "Parameters": [
                        {"ParameterKey": "Domain", "ParameterValue": CONFIG.domain},
                    ],
                    "Capabilities": ["CAPABILITY_NAMED_IAM"],
                    "Tags": [OWNER_TAG],
                    "EnableTerminationProtection": True,
                },
            )
            stub.add_response(
                "describe_stacks", {"Stacks": [stack()]}, {"StackName": CONFIG.stack}
            )
            self.assertEqual(
                ensure_stack(Session(cloudformation=cf), CONFIG, log=lambda _: None)[
                    "StackId"
                ],
                STACK_ID,
            )

    def test_existing_owned_stack_is_reused_and_foreign_or_drifted_stack_is_refused(
        self,
    ):
        for kind in ["owned", "foreign", "drifted"]:
            cf = client("cloudformation")
            s = stack()
            if kind == "foreign":
                s["Tags"] = []
            with Stubber(cf) as stub:
                stub.add_response(
                    "describe_stacks", {"Stacks": [s]}, {"StackName": CONFIG.stack}
                )
                if kind != "foreign":
                    value = json.loads(template_json())
                    if kind == "drifted":
                        value["Description"] = "changed outside kit"
                    stub.add_response(
                        "get_template",
                        {"TemplateBody": json.dumps(value)},
                        {"StackName": STACK_ID, "TemplateStage": "Original"},
                    )
                if kind == "owned":
                    stub.add_response(
                        "describe_stacks", {"Stacks": [s]}, {"StackName": CONFIG.stack}
                    )
                    ensure_stack(Session(cloudformation=cf), CONFIG, log=lambda _: None)
                else:
                    with self.assertRaises(ValueError):
                        ensure_stack(
                            Session(cloudformation=cf), CONFIG, log=lambda _: None
                        )

    def test_failed_stack_is_not_deleted_or_recreated(self):
        cf = client("cloudformation")
        with Stubber(cf) as stub:
            s = stack("ROLLBACK_COMPLETE")
            stub.add_response(
                "describe_stacks", {"Stacks": [s]}, {"StackName": CONFIG.stack}
            )
            stub.add_response(
                "get_template",
                {"TemplateBody": template_json()},
                {"StackName": STACK_ID, "TemplateStage": "Original"},
            )
            stub.add_response(
                "describe_stacks", {"Stacks": [s]}, {"StackName": CONFIG.stack}
            )
            with self.assertRaises(ValueError):
                ensure_stack(Session(cloudformation=cf), CONFIG, log=lambda _: None)

    def credentials_stubs(self, iam, existing):
        stub = Stubber(iam)
        stub.activate()
        stub.add_response(
            "get_user",
            {
                "User": {
                    "UserName": USER,
                    "UserId": "AIDATEST0000000000000",
                    "Arn": ARN,
                    "CreateDate": DATE,
                    "Path": "/",
                    "Tags": [OWNER_TAG],
                }
            },
            {"UserName": USER},
        )
        stub.add_response(
            "list_access_keys", {"AccessKeyMetadata": existing}, {"UserName": USER}
        )
        return stub

    def test_saved_runtime_key_is_reused_without_rotation(self):
        with tempfile.TemporaryDirectory() as parent:
            files = PrivateFiles(Path(parent) / "instance")
            files.json("runtime.private.json", RUNTIME)
            iam = client("iam")
            stub = self.credentials_stubs(
                iam,
                [
                    {
                        "UserName": USER,
                        "AccessKeyId": KEY,
                        "Status": "Active",
                        "CreateDate": DATE,
                    }
                ],
            )
            try:
                saved, _ = ensure_credentials(
                    Session(iam=iam), files, CONFIG, stack(), ACCOUNT
                )
                self.assertEqual(saved, RUNTIME)
                stub.assert_no_pending_responses()
            finally:
                stub.deactivate()

    def test_unknown_existing_keys_are_never_silently_replaced(self):
        with tempfile.TemporaryDirectory() as parent:
            files = PrivateFiles(Path(parent) / "instance")
            iam = client("iam")
            stub = self.credentials_stubs(
                iam, [{"AccessKeyId": KEY, "Status": "Active", "CreateDate": DATE}]
            )
            try:
                with self.assertRaises(ValueError):
                    ensure_credentials(
                        Session(iam=iam), files, CONFIG, stack(), ACCOUNT
                    )
                stub.assert_no_pending_responses()
            finally:
                stub.deactivate()

    def test_new_key_is_revoked_if_private_persistence_fails(self):
        with tempfile.TemporaryDirectory() as parent:
            files = PrivateFiles(Path(parent) / "instance")
            iam = client("iam")
            stub = self.credentials_stubs(iam, [])
            stub.add_response(
                "create_access_key",
                {
                    "AccessKey": {
                        "UserName": USER,
                        "AccessKeyId": KEY,
                        "Status": "Active",
                        "SecretAccessKey": "synthetic-secret-not-valid-at-aws",
                        "CreateDate": DATE,
                    }
                },
                {"UserName": USER},
            )
            stub.add_response(
                "delete_access_key", {}, {"UserName": USER, "AccessKeyId": KEY}
            )
            try:
                with patch.object(files, "json", side_effect=OSError("disk full")):
                    with self.assertRaises(OSError):
                        ensure_credentials(
                            Session(iam=iam), files, CONFIG, stack(), ACCOUNT
                        )
                stub.assert_no_pending_responses()
            finally:
                stub.deactivate()


class UserFlow(unittest.TestCase):
    def test_complete_bootstrap_persists_a_new_key_and_private_native_configuration(
        self,
    ):
        with tempfile.TemporaryDirectory() as parent:
            output = Path(parent) / "instance"
            ses = client("sesv2")
            cf = client("cloudformation")
            iam = client("iam")
            sts = client("sts")
            with (
                Stubber(ses) as se,
                Stubber(cf) as cs,
                Stubber(iam) as im,
                Stubber(sts) as st,
            ):
                se.add_response("get_account", READY_ACCOUNT, {})
                se.add_response(
                    "get_email_identity",
                    READY_IDENTITY,
                    {"EmailIdentity": "example.com"},
                )
                st.add_response(
                    "get_caller_identity",
                    {
                        "UserId": "operator",
                        "Account": ACCOUNT,
                        "Arn": "arn:aws:iam::" + ACCOUNT + ":user/operator",
                    },
                    {},
                )
                cs.add_response(
                    "describe_stacks",
                    {"Stacks": [stack()]},
                    {"StackName": CONFIG.stack},
                )
                cs.add_response(
                    "get_template",
                    {"TemplateBody": template_json()},
                    {"StackName": STACK_ID, "TemplateStage": "Original"},
                )
                cs.add_response(
                    "describe_stacks",
                    {"Stacks": [stack()]},
                    {"StackName": CONFIG.stack},
                )
                im.add_response(
                    "get_user",
                    {
                        "User": {
                            "UserName": USER,
                            "UserId": "AIDATEST0000000000000",
                            "Arn": ARN,
                            "CreateDate": DATE,
                            "Path": "/",
                            "Tags": [OWNER_TAG],
                        }
                    },
                    {"UserName": USER},
                )
                im.add_response(
                    "list_access_keys", {"AccessKeyMetadata": []}, {"UserName": USER}
                )
                im.add_response(
                    "create_access_key",
                    {
                        "AccessKey": {
                            "UserName": USER,
                            "AccessKeyId": KEY,
                            "Status": "Active",
                            "SecretAccessKey": RUNTIME["secretAccessKey"],
                            "CreateDate": DATE,
                        }
                    },
                    {"UserName": USER},
                )
                session = Session(sesv2=ses, cloudformation=cf, iam=iam, sts=sts)
                lines = []
                args = parser().parse_args(
                    [
                        "setup",
                        "--region",
                        "eu-west-1",
                        "--domain",
                        "example.com",
                        "--sender",
                        "news@example.com",
                        "--output",
                        str(output),
                        "--apply",
                    ]
                )
                with patch(
                    "ghost_ses.cli.source_archive",
                    return_value=b"synthetic source archive",
                ):
                    self.assertEqual(
                        run(
                            args, session_factory=lambda **_: session, out=lines.append
                        ),
                        0,
                    )
                for stub in [se, cs, im, st]:
                    stub.assert_no_pending_responses()
                state = PrivateFiles(output).read("runtime.private.json")
                self.assertEqual(state["accessKeyId"], KEY)
                self.assertNotIn(state["bridgeApiKey"], "\n".join(lines))
                self.assertNotIn(state["secretAccessKey"], "\n".join(lines))
                fragment = PrivateFiles(output).read("ghost.config.private.json")
                self.assertEqual(fragment["mail"]["transport"], "SES")
                self.assertTrue((output / "bridge" / "Dockerfile").exists())
                moved = Path(parent) / "moved"
                output.rename(moved)
                self.assertEqual(
                    run(
                        parser().parse_args(["render", "--instance", str(moved)]),
                        out=lambda _: None,
                    ),
                    0,
                )
                override = PrivateFiles(moved).read("ghost.override.yaml")
                self.assertEqual(
                    override["services"]["ghost-ses-bridge"]["build"]["context"],
                    str(moved / "bridge"),
                )

    def test_setup_is_read_only_by_default(self):
        ses = client("sesv2")
        s = Session(sesv2=ses)
        lines = []
        with Stubber(ses) as stub:
            stub.add_response("get_account", READY_ACCOUNT, {})
            stub.add_response(
                "get_email_identity", READY_IDENTITY, {"EmailIdentity": "example.com"}
            )
            args = parser().parse_args(
                [
                    "setup",
                    "--region",
                    "eu-west-1",
                    "--domain",
                    "example.com",
                    "--sender",
                    "news@example.com",
                ]
            )
            self.assertEqual(
                run(args, session_factory=lambda **_: s, out=lines.append), 0
            )
        self.assertEqual(s.requested, ["sesv2"])
        self.assertIn("Read-only", "\n".join(lines))
        self.assertNotIn("synthetic-secret", "\n".join(lines))

    def test_configuration_uses_native_ses_v2_and_one_credential_without_smtp(self):
        with tempfile.TemporaryDirectory() as parent:
            files = PrivateFiles(Path(parent) / "instance")
            config = Config(**(CONFIG.public() | {"name": "A $Newsletter"}))
            fragment = render(files, config, RUNTIME, OUTPUTS, max_rate=1)
            self.assertEqual(fragment["mail"]["transport"], "SES")
            self.assertEqual(
                fragment["mail"]["options"]["secretAccessKey"],
                RUNTIME["secretAccessKey"],
            )
            self.assertNotIn("SMTP", json.dumps(fragment))
            self.assertNotIn("auth", fragment["mail"]["options"])
            compose = files.read("ghost.override.yaml")
            bridge = compose["services"]["ghost-ses-bridge"]
            self.assertEqual(
                bridge["environment"]["AWS_ACCESS_KEY_ID"],
                fragment["mail"]["options"]["accessKeyId"],
            )
            self.assertEqual(bridge["environment"]["RATE_LIMIT"], "0.8")
            self.assertIn(
                "$$Newsletter",
                compose["services"]["ghost"]["environment"]["mail__from"],
            )
            self.assertNotIn("ports", bridge)
            self.assertEqual(bridge["labels"]["traefik.enable"], "false")
            self.assertEqual(
                set(compose["services"]["ghost"]["networks"]), {"default", "ghost_ses"}
            )
            before = (files.path / "ghost.override.yaml").read_bytes()
            render(files, config, RUNTIME, OUTPUTS, max_rate=1)
            self.assertEqual((files.path / "ghost.override.yaml").read_bytes(), before)

    def test_doctor_refuses_a_profile_from_another_account(self):
        with tempfile.TemporaryDirectory() as parent:
            files = PrivateFiles(Path(parent) / "instance")
            files.json("config.json", CONFIG.public())
            files.json("runtime.private.json", RUNTIME)
            sts = client("sts")
            session = Session(sts=sts)
            with Stubber(sts) as st:
                st.add_response(
                    "get_caller_identity",
                    {
                        "UserId": "other",
                        "Account": "999999999999",
                        "Arn": "arn:aws:iam::999999999999:user/other",
                    },
                    {},
                )
                args = parser().parse_args(
                    [
                        "doctor",
                        "--instance",
                        str(files.path),
                        "--profile",
                        "wrong-profile",
                    ]
                )
                with self.assertRaisesRegex(ValueError, "different account"):
                    run(args, session_factory=lambda **_: session, out=lambda _: None)
            self.assertEqual(session.requested, ["sts"])

    def test_aws_permission_errors_do_not_echo_credentials(self):
        error = ClientError(
            {
                "Error": {
                    "Code": "AccessDeniedException",
                    "Message": "secret leak " + RUNTIME["secretAccessKey"],
                }
            },
            "GetAccount",
        )
        with (
            patch("ghost_ses.cli.run", side_effect=error),
            patch("sys.stderr", new_callable=io.StringIO) as stderr,
        ):
            self.assertEqual(main(["template"]), 1)
            self.assertNotIn(RUNTIME["secretAccessKey"], stderr.getvalue())
            self.assertIn("ses:GetAccount", stderr.getvalue())

    def test_simulator_command_cannot_accept_a_customer_recipient(self):
        with (
            patch("sys.stderr", new_callable=io.StringIO),
            self.assertRaises(SystemExit),
        ):
            parser().parse_args(["test", "--to", "customer@example.com"])
        with tempfile.TemporaryDirectory() as parent:
            files = PrivateFiles(Path(parent) / "instance")
            files.json("config.json", CONFIG.public())
            files.json("runtime.private.json", RUNTIME)
            ses = client("sesv2")
            sts = client("sts")
            s = Session(sesv2=ses, sts=sts)
            with Stubber(ses) as stub, Stubber(sts) as st:
                st.add_response(
                    "get_caller_identity",
                    {"UserId": "runtime", "Account": ACCOUNT, "Arn": ARN},
                    {},
                )
                stub.add_response("get_account", READY_ACCOUNT, {})
                stub.add_response(
                    "get_email_identity",
                    READY_IDENTITY,
                    {"EmailIdentity": "example.com"},
                )
                stub.add_response(
                    "send_email",
                    {"MessageId": "synthetic-message-id"},
                    {
                        "FromEmailAddress": "news@example.com",
                        "Destination": {
                            "ToAddresses": ["success@simulator.amazonses.com"]
                        },
                        "Content": {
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
                    },
                )
                args = parser().parse_args(["test", "--instance", str(files.path)])
                lines = []
                self.assertEqual(
                    run(args, session_factory=lambda **_: s, out=lines.append), 0
                )
                self.assertIn("SES API v2", "\n".join(lines))


if __name__ == "__main__":
    unittest.main()
