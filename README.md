# Gathered Type Marketing

Gathered Type Marketing is a self-hosted publishing and campaign workspace for independent publishers. Ghost® runs the website, staff accounts, newsletters, and membership. Page Studio adds guided workflows for books, resources, campaigns, contests, events, and newsletter drafts. Contacts handles form submissions and optional download gates. Publisher-owned content starts from an empty catalog.

Gathered Type Marketing is an independent project. Ghost Foundation does not provide or endorse it.

## Launch Marketing with your AI agent

Create a landing page, preview a newsletter and manage contacts in Ghost. Plan for a domain and email delivery. Ghost newsletter sends also need a Mailgun account.

You own the hosting account and pay the provider directly. Copy this prompt into an AI coding agent that can run commands.

```text
Help me launch Marketing from
https://github.com/Gathered-Type/gathered-type-marketing
Read AGENTS.md and setup/README.md. Ask about my domain, budget and region.
Compare my existing hosting, if any, with a low-cost server. Estimate the
monthly bill including backups and email. Use Coolify or Docker in my account.
Ask before spending money, changing DNS or making the site public.
Keep secrets out of chat. Help me set up mail and the landing page theme. Leave
subscriber sends off until I approve.
Check sign-in, storage and backups. Show me how to restart and update it.
If we fix a setup problem others may face, offer to draft a pull request. Keep
our details private and ask before sharing anything.
```

**Prefer to do it yourself?** [Set up Coolify](setup/README.md#recommended-for-a-dashboard), [use Docker with automatic HTTPS](setup/README.md#alternative-for-one-vps-without-a-dashboard) or [try it locally](setup/README.md#optional-local-trial) before renting a server.

<details>
<summary>Instructions for AI agents</summary>

Read [AGENTS.md](AGENTS.md) and the [setup guide](setup/README.md) first. Preserve existing installations. For a new server, prepare private settings with `node setup/host.mjs YOUR_HOSTNAME --json`. After the owner fills in missing values, add `--check` to validate them. For a local trial only, use `node setup.mjs check --json`, then `node setup.mjs start --json`. Verify a running trial with `node setup.mjs verify --json`. Keep credentials in private settings.

</details>

**Help other teams.** Did you make setup easier or fix a bug? Your agent can [prepare a pull request](CONTRIBUTING.md) for you to review. For example, you could share a fix for a newsletter layout that breaks on small screens while keeping the mailing list, campaign text and sender details private.

## Run locally

Install Docker with the Compose v2 plugin. Run from the repository root.
Use the Compose files and Dockerfiles from the same release. Every application
image uses the repository root as its Docker build context. Update older
Compose files that built from individual service directories before rebuilding.

```sh
cp -n .env.example .env
chmod 600 .env
```

In `.env`, set `GHOST_DB_PASSWORD`, `GHOST_DB_ROOT_PASSWORD`, and `GHOST_CONNECTOR_KEY` to three separate values. Run `openssl rand -hex 24` once for each value. Set `BRAND_NAME` to your publication name. If you change `LOCAL_PORT`, use the same port in `PUBLIC_ORIGIN`. Choose a separate unused `MAIL_PORT`.

```sh
docker compose -p orchard-marketing up --build -d --wait --wait-timeout 240
curl -fsS -o /dev/null http://localhost:2368/
curl -fsS -o /dev/null http://localhost:2368/admin/
curl -fsS http://localhost:2368/_gathered-type/healthz
curl -fsS http://localhost:8025/api/v1/messages
```

Open [Ghost Admin](http://localhost:2368/admin/) and create the owner account. Use a local password and a synthetic email address such as `owner@example.invalid`. The [Mailpit inbox](http://localhost:8025/) captures staff invites, member verification links, and other transactional mail. The local stack has loopback-only ports, an internal Docker network, and no bulk mail provider.

Set your title, logo, icon, and publication language in **Settings → Design & branding** and **Settings → General**. Optional `BRAND_LOGO_URL`, `BRAND_ICON_URL`, and `BRAND_SHOP_URL` in `.env` customize the Studio interface. Use image URLs your browser can reach.

### Install the landing theme

Build the theme on the host with Python 3.12 or later and Node.js 22 or later,
using Source from the running Ghost image.

```sh
(
  source_archive=$(mktemp)
  trap 'unlink "$source_archive"' EXIT
  docker compose -p orchard-marketing exec -T ghost \
    tar -C /var/lib/ghost/current/content/themes/source -cf - . > "$source_archive" &&
    SOURCE_THEME_ARCHIVE="$source_archive" python3 page-studio/build-theme.py
)
```

Upload and activate `outputs/gathered-type-source.zip` under **Settings → Design & branding → Change theme**. Set optional home and bookshop URLs in the theme's site-wide settings.

In Ghost Admin choose **Create a landing page → Book page**. Enter your own title, author, and description. Upload a JPG, PNG, or WebP front cover that you have rights to use. Choose a printed edition, PDF, or audiobook, then review the layout and save a draft. Khmer publications can use dedicated book layouts and optional Khmer drafting. The localized Showcase layout supports other publication languages. Campaign and signup forms include Khmer, English, and Spanish. See [how to add a language](docs/localization.md).

### Make 3D book mockups

Add the renderer to generate standing books, stacks, tablet scenes, and other visuals from your covers. It renders procedural geometry and lighting in Chromium. Use a front cover at least 800 pixels tall and an optional spine image. The wizard also supports a flat cover.

```sh
docker compose -p orchard-marketing -f compose.yaml -f compose.mockups.yaml \
  up --build -d --wait --wait-timeout 240
```

Choose **Make the mockups** in the book wizard. Use the same two Compose files in subsequent commands for this project.

### Stop or troubleshoot

```sh
docker compose -p orchard-marketing ps
docker compose -p orchard-marketing logs --tail 100
docker compose -p orchard-marketing down
```

`down` preserves the Ghost database, Ghost content, and Contacts volumes. Repeat the same project name to reuse those volumes.

## Publish on your domain

Follow [the self-hosting guide](docs/self-hosting.md) to set up TLS, real transactional SMTP, Ghost's native Mailgun newsletter delivery, and backups. The separately licensed [Gathered Type SES Bridge](ghost-ses-kit/) includes an optional community bridge for Amazon SES.

See [Page Studio](page-studio/README.md) for the authoring tools and [Contacts](contests/README.md) for campaign setup and integrations. License terms for each component are listed in [Third-party notices](THIRD_PARTY_NOTICES.md).

Ghost is a trademark of Ghost Foundation - <https://ghost.org>
