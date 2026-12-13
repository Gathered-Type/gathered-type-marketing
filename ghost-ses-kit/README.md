# Gathered Type SES Bridge

An **unofficial, open-source installation kit** for self-hosted Ghost® and Amazon
SES. Enter your region, verified sending domain and sender address; the kit wires
AWS together and generates private Ghost configuration. No SMTP password or
manually constructed MIME message is required.

**Status: 0.1.0a1 — release candidate for staging.** Ghost 6.73.0 is the tested
baseline. Native SES v2 mailer compatibility, provisioning/recovery tests,
CloudFormation schema validation and a source-built bridge are checked. A fresh
CloudFormation deployment still needs an AWS staging acceptance run before this
is described as a production-certified installer.

## What it does

- Uses Ghost's **native SES API v2 transport** for transactional mail.
- Uses the existing **Mailgun-compatible SES bridge** for newsletters, including
  delivery/bounce/complaint feedback and suppression handling.
- Creates the queues, dead-letter queues, SNS feedback route, SES configuration
  set and scoped runtime IAM user in one CloudFormation stack.
- Generates one runtime AWS credential for both paths. Setup can use an SSO or
  CloudShell role; those provisioning credentials are never placed in Ghost.
- Checks SES readiness and explains missing permissions. A simulator-only test
  command cannot take a customer recipient.
- Keeps Ghost core unchanged and preserves native newsletter editing/sending.

This packages proven community delivery code, rather than claiming a new email
engine. The bridge is [jcastro/mailgun-ses-proxy](https://github.com/jcastro/mailgun-ses-proxy),
derived from typetale-app's proxy. The complete kit is **AGPL-3.0-only**; see
[NOTICE](NOTICE) and [LICENSE](LICENSE).

## Why an adapter is still needed

SES v2 can send structured HTML/text, templates and attachments over HTTPS.
Ghost's newsletter integration still speaks Mailgun's authentication, request,
event and suppression protocol. SES's HTTP API is a different protocol. The
bridge translates that boundary; it does not replace SES v2 with SMTP.

Ghost 6.73.0's `@tryghost/nodemailer` 2.3.19 also accepts `mail.transport: "SES"`
and constructs the SES v2 SDK client from normal JSON options. That is the
transactional path this kit generates. Nodemailer may internally compose MIME;
the operator supplies ordinary mail configuration, not raw messages.

```mermaid
flowchart LR
    Transactional[Ghost transactional mail] --> Native[Native SES v2 transport]
    Native --> SES[Amazon SES API v2]
    Newsletter[Ghost newsletters] --> Bridge[Mailgun-compatible bridge]
    Bridge --> SES
    SES --> SNS[Feedback topic]
    SNS --> Queue[Private event queue]
    Queue --> Bridge
    Bridge --> Events[Ghost events and suppressions]
```

## Before installation

Read the [cost comparison](docs/costs.md) before choosing an SES plan. API v2 and
SMTP have the same SES sending rate on a given plan; the bridge also uses
SQS/SNS and local hosting. An [offline calculator](docs/cost-calculator.html)
compares the current à-la-carte and Essentials sending rates.

Use Python 3.10+ on Linux/macOS/WSL, Docker Compose 2.20+, an existing Ghost Docker
Compose deployment and an AWS setup profile/role authorized to provision the
stack's resources. Current commercial AWS regions are supported; China/GovCloud
partitions are outside this initial release.

In the **same SES region**, your domain must be verified with DKIM signing ready,
sending enabled and production access approved. The kit checks these conditions;
it cannot bypass DNS ownership checks or AWS's production review. Domain setup
is described in [AWS's SES identity guide](https://docs.aws.amazon.com/ses/latest/dg/creating-identities.html).

An existing SMTP-only IAM user usually lacks CloudFormation/IAM and SES readiness
permissions. Use an authorized setup profile, or your normal CloudShell session.
The resulting runtime user has sending/worker/readiness permissions only.

## Install

Extract the release, then:

```sh
python3 -m venv .venv
. .venv/bin/activate
pip install .
```

The standard AWS SDK credential chain is used. For example, an existing SSO
profile can be authenticated with `aws sso login --profile my-setup`.
No credentials are passed as command-line flags or pasted into a JSON document.

Check Ghost's installed native mailer without sending email:

```sh
ghost-ses compatibility-script | \
  docker compose -f /path/to/your/compose.yaml exec -T ghost node -
```

Use the actual Ghost service name if it is not `ghost`. The script replaces the
AWS SDK send method inside its own short-lived process; it changes no Ghost
files or settings and verifies HTML plus an attachment without network sending.

Run the readiness check and inspect the planned resources:

```sh
ghost-ses setup \
  --region eu-west-1 \
  --domain example.com \
  --sender newsletter@example.com \
  --name 'Example Newsletter' \
  --profile my-setup
```

Then repeat with `--apply`. Omit `--profile` in CloudShell or when using the
standard environment/role credential chain. An optional `--ghost-service` names
your existing Compose service. `--stack` and `--output` allow a distinct instance.

`--apply` creates AWS resources and a dedicated runtime key. It saves that key
privately and generates an installation directory. It does **not** restart Ghost,
change your current deployment or send customer mail.

The release bundles the checksum-pinned upstream source. A pip-only installation
downloads and verifies that same archive before provisioning anything.

## Apply the generated deployment

The default output is `ghost-ses-instance/`, mode 700. Files are mode 600:

| File | Purpose |
| --- | --- |
| `ghost.override.yaml` | Private Compose additions/overrides for your existing Ghost service, bridge and bridge database |
| `ghost.config.private.json` | Mail/bulk-email fragment for a manually managed Ghost config file |
| `ghost.env.private.json` | Equivalent environment values for a deployment manager such as Coolify |
| `runtime.private.json` | Recoverable runtime credential and generated bridge/database secrets |
| `resources.json`, `cloudformation.json`, `config.json`, `readiness.json` | Instance/resource metadata |
| `bridge/` | Pinned source, patch, Dockerfile and notice for building the bridge |

These generated configuration files contain credentials. Keep them outside a
public checkout, preserve their private permissions, and do not paste them into
issues or logs. The release archive includes none of them.

If setup ran on another machine, copy the **whole private instance directory** to
the Docker host, preserving its permissions, and regenerate local build paths:

```sh
ghost-ses render --instance /srv/ghost-ses-instance
```

From your existing deployment directory, validate the combined configuration
without printing its secret values:

```sh
docker compose -f compose.yaml \
  -f /srv/ghost-ses-instance/ghost.override.yaml config --quiet
```

Build/start the new bridge and its database, then recreate only your Ghost
service to apply its generated mail settings:

```sh
docker compose -f compose.yaml \
  -f /srv/ghost-ses-instance/ghost.override.yaml build ghost-ses-bridge

docker compose -f compose.yaml \
  -f /srv/ghost-ses-instance/ghost.override.yaml \
  up -d --wait --wait-timeout 180 ghost-ses-db ghost-ses-bridge

docker compose -f compose.yaml \
  -f /srv/ghost-ses-instance/ghost.override.yaml \
  up -d --no-deps ghost
```

The additions retain the original Ghost service's database, volumes, ports,
labels and existing networks. The new bridge/database expose no host ports and
explicitly disable Traefik discovery. Review any custom network rules before
applying to a deployment manager.

For Coolify, build/copy the bridge context onto its server and merge the generated
services/environment values into its saved Compose source, preserving Coolify's
managed networks and labels. The kit does not require a Coolify API token. Do not
replace the full saved stack with the override alone. See
[deployment and recovery](docs/operations.md).

In Ghost's newsletter/support settings, use sender addresses within the verified
domain. `--sender` sets the default transactional sender; the IAM policy permits
that domain and its subdomains so Ghost can use separate newsletter/support
addresses. External reply-to addresses are allowed. The kit does not edit Ghost's
publication/member database.

## Check and test

```sh
ghost-ses doctor --instance /srv/ghost-ses-instance
```

This uses the saved runtime key to check SES account/identity readiness and quotas;
it sends no mail. `--profile my-setup` can instead use an operator profile. It does
not certify that Ghost containers, feedback workers or inbox delivery are healthy.

For an explicit **one-message, SES v2 API** test:

```sh
ghost-ses test --instance /srv/ghost-ses-instance
```

The recipient is fixed to `success@simulator.amazonses.com`. Acceptance proves SES
accepted the API request. It does not prove inbox placement or the newsletter
feedback loop. Complete [the staging acceptance checks](docs/operations.md) before
sending a real campaign. The simulator test uses the structured `Content.Simple`
API and constructs no MIME.

## Recovery and upgrades

Rerun setup with the same options and private directory after an interrupted
provisioning run. Owned, unchanged stacks and active saved keys are reused. A
foreign stack, changed template, mismatched account or unknown existing key is
refused. If saving a newly created key fails, that newly created key is revoked.
Setup never silently rotates an existing key or replaces an existing stack.

CloudFormation termination protection is enabled. Queues and the runtime user are
retained on removal to avoid destroying queued mail or silently losing recoverable
credentials. See the explicit cleanup/revocation process in
[the operations guide](docs/operations.md). Keep both the bridge database and AWS
queues backed up/retained through a deployment migration.

## Development and source releases

```sh
pip install -e . cfn-lint build
python -m unittest discover -s tests -v
ghost-ses template > /tmp/ghost-ses-template.json
cfn-lint /tmp/ghost-ses-template.json
python -m build
# Optional full Docker checks (build + isolated DB, no AWS email):
python tests/integration.py
python release.py --output /path/to/releases
```

The source release uses a whitelist of package/tests/docs/build files and includes
the complete pinned upstream archive under `vendor/`. Runtime secrets, `.local`,
virtual environments and generated instance directories are excluded. The bridge
image also carries its corresponding source/build files under
`/app/corresponding-source/`.

Research and primary sources are recorded in [the research notes](docs/research.md).

Ghost is a trademark of Ghost Foundation - <https://ghost.org>
