# SES costs: SMTP, API v2 and the bridge

Checked **30 October 2026**, USD, **Asia Pacific (Singapore), ap-southeast-1**.
These are estimates from published rates, not an AWS bill. Taxes, credits,
outbound data, hosting and optional features are excluded from the sending table.
The [interactive comparison](cost-calculator.html) works as a standalone local
HTML file and sends no data to a server.

## What changes when using API v2?

**SES charges the same sending rate for SMTP and API v2 on the same pricing
plan.** Sending is charged per recipient, not per HTTP request: a bulk API request
to 50 recipients still incurs 50 recipient charges. Structured HTML, attachments
and templates do not introduce a separate API v2 subscription.

A Ghost® installation can use SMTP for transactional messages and an SES-backed
Mailgun-compatible bridge for newsletters. The kit uses SES API v2 for both.
The bridge still requires a database and feedback queues.

| Ghost path | Sending interface | Cost implication |
| --- | --- | --- |
| SMTP with an SES-backed newsletter bridge | SES SMTP for transactional mail, SES API v2 for newsletters | Both use the same SES sending rate |
| Gathered Type SES Bridge | SES API v2 for both | The same sending rate applies. The kit provides the bridge setup |

## Sending rates and plans

At up to 10 million outbound recipients/month, à-la-carte sending is
**$0.10/1,000**, while **Essentials is $0.16/1,000**, including SES deliverability
features. Neither has a fixed monthly plan fee. Pro adds **$105/account/region/month**
and **$0.22/1,000**; Enterprise adds **$500** and **$0.23/1,000**.
The protocol does not select the plan. [AWS SES pricing](https://aws.amazon.com/ses/pricing/).

| Monthly recipient sends | À-la-carte SMTP | À-la-carte API v2 | Essentials, either interface |
| ---: | ---: | ---: | ---: |
| 1,000 | $0.10 | $0.10 | $0.16 |
| 10,000 | $1.00 | $1.00 | $1.60 |
| 100,000 | $10.00 | $10.00 | $16.00 |
| 1,000,000 | $100.00 | $100.00 | $160.00 |

Example formula: `subscribers × newsletters/month + transactional recipients`.
Count retries that actually resend email, and additional recipients, separately.
API batching reduces client requests, not billable recipients.

AWS introduced plans on 21 July 2026. New SES account/region combinations, and
those with no metered SES activity since 1 June 2025, start on Essentials.
Previously active accounts remain à-la-carte unless changed. Verify the plan in
the SES console for the actual sending region; this kit does not read or change
the billing plan. New customers also should not assume the former 3,000-message
SES allowance: AWS discontinued it for new customers on 21 July 2026; eligible
existing allowances continue to their expiry. Credits are account-dependent.
[AWS plan announcement](https://aws.amazon.com/blogs/messaging-and-targeting/introducing-amazon-simple-email-service-ses-pricing-plans/).

Essentials and basic à-la-carte are different feature bundles. À-la-carte SES
deliverability through Virtual Deliverability Manager (VDM) adds $0.07/1,000
at these volumes, plus applicable queries. Thus à-la-carte **with VDM** is about
$0.17/1,000 before query fees, versus $0.16/1,000 for Essentials. Basic event
publishing used by the bridge is separate from VDM. The kit does not enable VDM,
dedicated IPs, global endpoints or email validation; pre-existing account options
can still incur charges. SES lists attachment data at $0.12/GB in either path.
[AWS SES pricing](https://aws.amazon.com/ses/pricing/).

## Bridge queue and feedback costs

The kit uses one active send queue, one active feedback queue, one SNS topic,
and two passive dead-letter queues.
Their existence alone does not double request usage. Redrive, retries, additional
workers or extra setup operations can add requests.

For Singapore Standard queues/topics, the published request rates are:

| Item | Monthly free request pool | Rate after the pool |
| --- | --- | --- |
| SQS Standard | 1 million, shared across the account's regions | $0.40/million at ordinary volumes |
| SNS Standard API | 1 million | $0.50/million |

SQS charges include empty receives, sends, deletes and visibility changes.
Payload chunks over 64 KB multiply request units. Batch size and event volume
matter: one email may generate send, delivery and multiple open events. These are
not one feedback request per newsletter. SNS-to-SQS has no per-message delivery
fee, but **data transfer can still be charged**. An off-AWS worker can incur SQS internet data transfer charges.
[SQS pricing](https://aws.amazon.com/sqs/pricing/),
[SNS pricing](https://aws.amazon.com/sns/pricing/),
[Singapore SQS price catalogue](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AWSQueueService/current/ap-southeast-1/index.json),
[Singapore SNS price catalogue](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonSNS/current/ap-southeast-1/index.json).

The pinned worker uses 20-second long polling. Two otherwise idle workers running
for 30 days make roughly `2 × 30 × 24 × 3600 / 20 = 259,200` empty receives,
**$0.10368 before any free pool**. Processing time and occupied polls change that
number. This baseline is inside the SQS allowance if it is available to this
workload; it is not a promise that the AWS account has no queue bill.

For a conservative request-only example, assume two feedback events per
newsletter recipient (send and delivery), messages below 64 KB, no retries,
one send-queue job per 1,000 recipients, no feedback batching, and the idle
baseline above. Actual Ghost job sizes and open-event counts vary. Approximate
request units are:

```text
SQS = 259,200 + 3 × ceil(newsletter recipients / 1,000) + 3 × feedback events
SNS = feedback events
```

| Newsletter recipients/month | SQS units | SNS units | SQS + SNS request charges with both full free pools available | With neither pool available |
| ---: | ---: | ---: | ---: | ---: |
| 10,000 | 319,230 | 20,000 | $0.00 | $0.14 |
| 100,000 | 859,500 | 200,000 | $0.00 | $0.44 |
| 1,000,000 | 6,262,200 | 2,000,000 | $2.60 | $3.50 |

This intentionally ignores batching savings and adds an idle baseline to
processing requests; it is an illustration, not a bound. More opens, duplicates,
retries, extra consumers or larger payloads can exceed it. Data transfer is
excluded. The feedback worker requests batches of up to 10 and deletes in batches,
so ordinary request totals can be lower. Replacing the bridge with the kit does
not itself remove or materially change these existing queue costs.

## Hosting and practical choice

The kit runs a bridge container and a MySQL database alongside Ghost. Replacing
an existing bridge on a server with spare capacity need not change that server's
fixed invoice. Adding it to a deployment that previously had only SMTP does use
additional memory, CPU, storage and backups. A larger server or a separately
hosted database changes the total. No server-price saving is assumed here.

Keep the default architecture on shared SES IPs and avoid adding paid SES
features solely to make API v2 work. Check the account's actual regional plan and
feature use before choosing a bundle. For a complete monthly estimate, add:

```text
SES recipient charges + billed outbound data + optional SES features
+ SQS/SNS requests and transfer + incremental hosting/backups + tax - credits
```

The reason to use the kit is easier repeatable setup, feedback handling and one
runtime AWS credential. The sending-cost saving from SMTP to API v2 is **$0**
when the account plan and usage remain the same.

Ghost is a trademark of Ghost Foundation - <https://ghost.org>
