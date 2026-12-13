# Deployment, acceptance and recovery

## What must be tested in an AWS staging account

The automated suite validates the CloudFormation schema, exact boto3 request
shapes, ownership/idempotency, key persistence/revocation, private files,
configuration generation, missing permissions and simulator-only addressing.
It does not substitute for AWS creating an actual new stack. Before a stable
release, use a disposable verified domain/account and record:

1. Fresh `setup --apply` finishes, with a confirmed SQS subscription, enabled SES
   destination and correct scoped policies. No access key appears in stack outputs.
2. Rerunning setup preserves queue URLs, key ID and generated secrets. Interrupting
   the stack wait and resuming does not create another user/key.
3. `doctor` succeeds with only the generated runtime credential; that credential
   cannot create IAM/CloudFormation resources. Region/account mismatches fail clearly.
4. The merged Compose retains the database, volumes and custom networks configured for Ghost®. Both new
   containers are healthy, and neither has a public host port/router.
5. A Ghost test to a controlled recipient works through native SES v2. Check
   actual received SPF/DKIM/DMARC headers and the membership login/confirmation link.
6. A Ghost newsletter to only AWS's success/bounce/complaint simulator addresses
   passes through the bridge. Ghost sees corresponding delivery/failure/complaint
   events; hard bounces and complaints are suppressed on a retry. Test event
   pagination, correlation and retries, then test an actual one-click unsubscribe
   on a controlled subscriber. No real mailing list is needed for these checks.
7. Restart during queued sending recovers without silently dropping accepted work;
   investigate duplicate-delivery behavior at the SES acceptance/DB-commit boundary.
8. Queue failures reach the correct dead-letter queue, stay recoverable, and alert
   the operator. Restore the bridge DB from backup and validate it against retained
   queued batch IDs before processing resumes.

Do not describe the generic stack as production-certified until this acceptance
record exists. Existing site-specific deployments of the underlying proxy do not
prove every installation path in this new setup tool.

## Permissions and secret storage

The setup profile needs CloudFormation stack creation/read access and permission
to create/configure the stack's SES configuration set, SNS topic/subscription,
SQS queues/policies and named runtime IAM user/policy. It also needs STS identity,
SES account/domain reads, IAM user/access-key reads, and access-key creation/deletion.
Use an organization-approved provisioning role. Those credentials stay in the
standard AWS credential provider chain and are not saved by the kit.

The generated runtime user can send through SES v2 from the selected verified domain,
operate only the send/event queues, and read SES readiness for its region/domain.
It cannot provision resources. The bridge and Ghost use the same dedicated runtime
key; the Mailgun-compatible local API has a separate random bridge key.

The runtime IAM policy must include **`ses:SendRawEmail`**, as well as
`ses:SendEmail` and `ses:SendBulkEmail`. Ghost's native Nodemailer transport uses
SES v2 `SendEmailCommand` with `Content.Raw`; AWS checks the raw-email permission
for that payload. This does not use SMTP. The kit template includes all three
actions, restricted to the configured domain/resources. Existing manually
provisioned bridge users that have only the newsletter actions need this additive
permission before switching Ghost's transactional transport to SES.

There is no separate SMTP credential. Ghost's generated transactional config is:

```json
{
  "mail": {
    "transport": "SES",
    "options": {
      "region": "YOUR_REGION",
      "accessKeyId": "RUNTIME_ACCESS_KEY_ID",
      "secretAccessKey": "RUNTIME_SECRET"
    }
  }
}
```

The actual file also includes `mail.from` and `bulkEmail.mailgun` settings. Use the
generated private file, not the placeholders above. Ghost's native transport
support is checked against 6.73.0; validate older/newer versions with the included
no-network compatibility script before use.

## Backups and monitoring

Back up the whole private instance directory to encrypted storage, including
`runtime.private.json`. Store a consistent MySQL backup of `ghost-ses-data` and
retain the AWS queues. Queued payloads refer to bridge database rows; queues alone
cannot reconstruct a lost bridge database. Never use `docker compose down -v`
for a routine mail deployment.

Monitor queue age/depth, dead-letter queue depth, bridge health, SES account
sending status, complaint/bounce rates and your available quota. `doctor` checks
SES readiness only. It does not consume or delete queue messages.

The initial rate limit is conservative (80% of the observed SES rate, capped at
10 recipients/second) with one concurrent operation. This is an initial setting,
not a live quota watcher. Re-check after quota changes; coordinate other SES
senders sharing the account's allowance.

The bridge does not retain formatted newsletter contents when configured by the
kit, but its database still contains recipient/event data required for recovery
and suppression. Protect it as production data. The authenticated upstream
service includes dashboard/API capabilities; keeping it on a private Docker
network is part of this deployment's intended boundary.

## Existing Ghost and Coolify stacks

Use the generated override together with the original file and original Compose
project name. A new project name can create different volumes. Check the merged
configuration with `config --quiet`; printing the full config exposes credentials.

The generator includes Ghost's implicit `default` network and adds `ghost_ses`;
explicit base networks merge by name. Confirm specialized deployment-manager
network behavior before rollout. The new bridge is reached at
`http://ghost-ses-bridge:3000/v3` only on the shared private network. The existing
Ghost public URL and reverse proxy stay under the original stack's control.

Coolify stores its source Compose and renders managed container/network/volume
names. Merge the additions into that saved source rather than editing only the
running container. Copy the public bridge build context onto the Docker server
and point its `build.context` there. Set generated secret values through Coolify's
private environment/configuration facility. No Coolify credential is required in
the kit or the running bridge.

Retain your previous mail config for rollback. Revert only the mail/bulk settings
and restart Ghost if necessary; do not delete member records or the Ghost DB.
When moving from another bridge, drain/coordinate its send queue and preserve its
suppression state. Creating a new bridge database does not import old suppressions.

## Key rotation and teardown

Rotation is explicit: create a new scoped key for the same runtime user, update
both Ghost and bridge through private configuration, verify sending, then disable
and delete the old key. Back up the changed instance state. Do not rerun setup
with a missing credential file to force a new key; it intentionally refuses.

For complete removal, stop new newsletter scheduling and drain pending work.
Revoke the runtime access keys in IAM, retaining an audit/backup as appropriate.
Disable CloudFormation termination protection, then delete the stack only after
review. Retained queues and the runtime user require explicit later cleanup;
check every retained ARN/name before deleting them. The bridge DB/volume is a
separate retention decision. Setup has no automatic destructive cleanup command.

## Run the local checks

Run the [local integration tests](../README.md#development-and-source-releases) before
using the kit with a mailing list. On a staging deployment, use the SES mailbox
simulator to check delivery, bounce and complaint handling. Submit a transactional
message with an attachment to verify that the runtime account can send raw mail.

Ghost is a trademark of Ghost Foundation - <https://ghost.org>
