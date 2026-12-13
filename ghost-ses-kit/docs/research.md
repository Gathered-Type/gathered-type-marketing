# Research and implementation choices

Researched 30 October 2026. Only primary project/AWS sources informed the design.

## Mautic

Mautic supports interchangeable transports through its mailer layer. Its SES
plugins can add API sending, quotas and SNS callbacks. An SMTP client can submit
mail directly to SES. The Mailgun-compatible newsletter path in Ghost® needs an API
bridge.

- [Mautic email documentation](https://docs.mautic.org/en/7.0/channels/emails.html)
- [SES plugin implementation and configuration](https://github.com/pm-pmaas/etailors_amazon_ses)
- [Mautic SES feedback guidance](https://kb.mautic.org/article/how-to-handle-email-bounces-in-mautic.html)

No Mautic code was copied. The useful UX lesson is to ask for region/sender and
credentials once, handle infrastructure wiring, and show a clear connection test.

## Ghost and SES v2

Ghost's supported newsletter API remains Mailgun. SES API v2 is capable of
structured email, including templates and attachments, but is not wire-compatible
with Mailgun's auth, multipart sends, event pagination and suppression API.

- [Ghost newsletter provider limitation](https://docs.ghost.org/faq/mailgun-newsletters)
- [Ghost mail configuration](https://docs.ghost.org/config#mail)
- [AWS SES v2 SendEmail](https://docs.aws.amazon.com/ses/latest/APIReference-V2/API_SendEmail.html)
- [AWS SES v2 SendBulkEmail](https://docs.aws.amazon.com/ses/latest/APIReference-V2/API_SendBulkEmail.html)
- [Nodemailer SES v2 transport](https://nodemailer.com/transports/ses)

In Ghost 6.73.0, the `@tryghost/nodemailer` 2.3.19
wrapper constructs `SESv2Client` and `SendEmailCommand` from serialized mail
options. The included compatibility test exercises that code path with
stubbed AWS sending, including HTML and an attachment. It also validates the
newsletter configuration against Ghost's installed Mailgun client.

This makes SMTP unnecessary in the new kit. Native transactional mail and the
newsletter bridge both use SES API v2 with one dedicated runtime credential.
Nodemailer can compose MIME internally; operators do not construct MIME messages.

## Bridge provenance

- [jcastro/mailgun-ses-proxy](https://github.com/jcastro/mailgun-ses-proxy)
- Pinned commit: `8b4e787743d995a62f99dacf8ed4a2f71e113c8d`
- Archive SHA256: `f6197262ac15f9dd3adc099efea42bdc07a98d6c35cc44a2a941e28bbd139400`
- Upstream version: 2.1.15, derived from typetale-app, AGPL-3.0-only.

The kit builds this source with its lockfile and applies the existing small
`Message-Id` compatibility filter. Ghost 6.73 supplies per-recipient Message-Id
headers; SES controls the transmitted Message-Id. The rest of the provider and its
feedback/suppression behavior remain upstream. The kit is also AGPL-3.0-only and
includes the complete pinned source archive in its release.

## AWS wiring

- [Configuration set resource](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-ses-configurationset.html)
- [Event destination resource](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-ses-configurationseteventdestination.html)
- [SNS destination schema](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-properties-ses-configurationseteventdestination-snsdestination.html)
- [SNS to SQS through CloudFormation](https://repost.aws/knowledge-center/sqs-sns-subscribe-cloudformation)

All event resources share the chosen region. SNS publication is restricted to
this account/configuration set, and the event queue accepts only this topic.
Raw SNS delivery is disabled because upstream expects the SNS envelope. Queue
workers need no public callback or inbound AWS webhook endpoint. Access-key
secrets are created outside CloudFormation outputs and atomically persisted.

Ghost is a trademark of Ghost Foundation - <https://ghost.org>
