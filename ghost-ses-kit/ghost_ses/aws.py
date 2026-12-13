"""Provision once, recover safely, and keep setup permissions out of runtime."""

import json
import secrets
import time
from botocore.exceptions import ClientError
from .infrastructure import template_json

OWNER_TAG = {"Key": "GhostSesKit", "Value": "1"}
COMPLETE = {"CREATE_COMPLETE", "UPDATE_COMPLETE"}


def readiness(session, config):
    ses = session.client("sesv2", region_name=config.region)
    account = ses.get_account()
    try:
        identity = ses.get_email_identity(EmailIdentity=config.domain)
    except ClientError as error:
        if error.response["Error"]["Code"] != "NotFoundException":
            raise
        identity = {}
    dkim = identity.get("DkimAttributes", {})
    checks = {
        "productionAccess": bool(account.get("ProductionAccessEnabled")),
        "sendingEnabled": bool(account.get("SendingEnabled")),
        "domainVerified": bool(identity.get("VerifiedForSendingStatus")),
        "dkimReady": dkim.get("Status") == "SUCCESS"
        and dkim.get("SigningEnabled", False),
    }
    return {
        "region": config.region,
        "domain": config.domain,
        "checks": checks,
        "ready": all(checks.values()),
        "quota": account.get("SendQuota", {}),
        "dkimRecords": [
            {
                "type": "CNAME",
                "name": token + "._domainkey." + config.domain,
                "value": token + ".dkim.amazonses.com",
            }
            for token in dkim.get("Tokens", [])
        ],
    }


def describe(cf, stack):
    try:
        return cf.describe_stacks(StackName=stack)["Stacks"][0]
    except ClientError as error:
        if error.response["Error"][
            "Code"
        ] == "ValidationError" and "does not exist" in error.response["Error"].get(
            "Message", ""
        ):
            return None
        raise


def check_owned(stack, config, cf):
    if OWNER_TAG not in stack.get("Tags", []):
        raise ValueError(
            "This stack is not owned by Gathered Type SES Bridge. Choose a different stack name."
        )
    parameters = {
        p["ParameterKey"]: p["ParameterValue"] for p in stack.get("Parameters", [])
    }
    if parameters.get("Domain") != config.domain:
        raise ValueError(
            "Stack domain differs. Use the matching instance directory or a different stack name."
        )
    existing = cf.get_template(StackName=stack["StackId"], TemplateStage="Original")[
        "TemplateBody"
    ]
    if isinstance(existing, str):
        existing = json.loads(existing)
    if existing != json.loads(template_json()):
        raise ValueError(
            "The stack template differs. Review a CloudFormation change set before upgrading; setup will not replace live resources."
        )


def ensure_stack(
    session, config, log=print, timeout=900, sleep=time.sleep, monotonic=time.monotonic
):
    cf = session.client("cloudformation", region_name=config.region)
    stack = describe(cf, config.stack)
    if stack:
        check_owned(stack, config, cf)
    else:
        log("Creating the Ghost SES stack (no access key is stored in CloudFormation).")
        cf.create_stack(
            StackName=config.stack,
            TemplateBody=template_json(),
            Parameters=[
                {"ParameterKey": "Domain", "ParameterValue": config.domain},
            ],
            Capabilities=["CAPABILITY_NAMED_IAM"],
            Tags=[OWNER_TAG],
            EnableTerminationProtection=True,
        )
    start, last_status = monotonic(), None
    while True:
        stack = describe(cf, config.stack)
        if not stack:
            raise ValueError(
                "The stack disappeared. Check CloudFormation before retrying."
            )
        status = stack["StackStatus"]
        if status != last_status:
            log("AWS stack: " + status)
            last_status = status
        if status in COMPLETE:
            return stack
        if status not in {
            "CREATE_IN_PROGRESS",
            "UPDATE_IN_PROGRESS",
            "UPDATE_COMPLETE_CLEANUP_IN_PROGRESS",
        }:
            raise ValueError(
                "CloudFormation did not complete. Review its stack Events; setup will not delete or recreate it."
            )
        if monotonic() - start >= timeout:
            raise ValueError(
                "CloudFormation is still running. Rerun setup with the same private instance directory to resume."
            )
        sleep(5)


def ensure_credentials(session, files, config, stack, account_id):
    outputs = {o["OutputKey"]: o["OutputValue"] for o in stack["Outputs"]}
    username = outputs["RuntimeUser"]
    expected_arn = (
        f"arn:aws:iam::{account_id}:user/{config.stack}-{config.region}-runtime"
    )
    if outputs["RuntimeUserArn"] != expected_arn:
        raise ValueError("Unexpected runtime user ARN. No key was created.")
    iam = session.client("iam")
    user = iam.get_user(UserName=username)["User"]
    if user["Arn"] != expected_arn or OWNER_TAG not in user.get("Tags", []):
        raise ValueError("Unexpected runtime user ownership. No key was created.")
    existing_keys = iam.list_access_keys(UserName=username)["AccessKeyMetadata"]
    saved = files.read("runtime.private.json")
    binding = {
        "config": config.public(),
        "account": account_id,
        "stackId": stack["StackId"],
    }
    if saved:
        if not all(
            isinstance(saved.get(key), str) and saved[key]
            for key in (
                "accessKeyId",
                "secretAccessKey",
                "bridgeApiKey",
                "dashboardSecret",
                "databasePassword",
                "databaseRootPassword",
            )
        ):
            raise ValueError(
                "Saved runtime state is incomplete. Restore its private backup; setup will not create another key."
            )
        if any(saved.get(key) != value for key, value in binding.items()):
            raise ValueError(
                "Private runtime state belongs to a different account, stack or configuration."
            )
        if not any(
            key["AccessKeyId"] == saved["accessKeyId"] and key["Status"] == "Active"
            for key in existing_keys
        ):
            raise ValueError(
                "Saved runtime key is not active. Restore or explicitly rotate it in IAM; setup never rotates live keys."
            )
        return saved, outputs
    if existing_keys:
        raise ValueError(
            "The runtime user already has access keys. Restore its private instance files; setup will not silently create another key."
        )
    access = iam.create_access_key(UserName=username)["AccessKey"]
    saved = {
        **binding,
        "accessKeyId": access["AccessKeyId"],
        "secretAccessKey": access["SecretAccessKey"],
        "bridgeApiKey": secrets.token_hex(32),
        "dashboardSecret": secrets.token_hex(48),
        "databasePassword": secrets.token_hex(32),
        "databaseRootPassword": secrets.token_hex(32),
    }
    try:
        files.json("runtime.private.json", saved)
    except BaseException:
        # Revoke only the key created by this call if we could not persist it.
        iam.delete_access_key(UserName=username, AccessKeyId=access["AccessKeyId"])
        raise
    return saved, outputs
