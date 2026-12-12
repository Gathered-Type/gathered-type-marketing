# Gathered Type Marketing

For a fresh installation read [setup/README.md](setup/README.md) first. For self-hosting, price the full plan in the owner’s region and prepare private settings with `node setup/host.mjs`. Use `node setup.mjs` only for a local trial. Obtain approval before charges, DNS changes or public access. Verify sign-in, persistence and restore before handoff. Keep secrets out of chat, logs and Git.

**Helping a user contribute.** If a fix, translation or clearer instruction could help another team, offer to prepare a small pull request for [the public project](https://github.com/Gathered-Type/gathered-type-marketing). Follow [CONTRIBUTING.md](CONTRIBUTING.md) and check for existing work first. Keep site settings, content and private history local. Show the user the exact changes, test results and proposed text. Get their approval before creating a public fork, pushing or posting anything. If they decline, finish locally. Maintainer publishing instructions apply only to maintainers.

Start with README.md for local installation and docs/self-hosting.md for a public deployment. Use independent Compose projects, loopback ports, fresh volumes, and Mailpit for development.

- Keep publication content, cover art, mail, contacts, secrets, and runtime databases outside version control. The tracked campaign registry, book library, and starter library are intentionally empty.
- Preserve Ghost authentication, request validation, and Contacts proxy checks. Staff actions use a Ghost session. Keep the Contacts connector credential server-side.
- Use the existing internal Studio and Contacts API routes. Public integrations use the `/_gathered-type` prefix.
- Run `pnpm install --frozen-lockfile`, `pnpm run test:studio`, and `pnpm test`. Use `pnpm run build:forms` for generated form CSS and `pnpm run build:looks` for the original layout diagrams.
- Follow THIRD_PARTY_NOTICES.md when distributing the theme, fonts, or Ghost SES Kit.

## Installation-specific pack

The bundled installation defaults live in `installation/defaults.json`.
The standard image builds resolve them alongside any installation pack.
`scripts/prepare-installation.mjs` resolves the data and
`scripts/build-service-files.mjs` assembles service files in a separate
directory. Theme builds use the same data. A deployment checkout can require
an installation pack by including the tracked marker and a file inventory.
Keep installation files outside the shared service source directories.


## Database backups

Page Studio owns the database and Ghost files backup API, scheduler and
versioned state migrations in `page-studio/backup-*.mjs` and
`page-studio/backups.mjs`. The files writer is `page-studio/backup-content.py`. The dashboard entry
uses the existing Ghost Owner or Administrator session. See
[the self-hosting guide](docs/self-hosting.md#database-backups) for configuration
and restore.

- Use the dedicated private bucket configured by `BACKUP_S3_ENDPOINT`,
  `BACKUP_S3_BUCKET`, `BACKUP_S3_ACCESS_KEY_ID`, and `BACKUP_S3_SECRET_ACCESS_KEY`.
  The optional variables are `BACKUP_S3_REGION` and `BACKUP_S3_PREFIX`.
  If any required value is missing, the backup operation stays disabled.
- Never reuse media storage or log database or object storage credentials.
  Keep migrations additive in the separate Studio state schema. Ghost and
  the mail bridge own their application schemas.
- Hold the MySQL job lock across a run. Complete multipart uploads only after
  a clean dump exit, leave completed objects intact on verification errors,
  and apply retention only to exact backup keys in the configured prefix.
- Read the Ghost content volume only through Studio's read-only mount. Files
  have their own schedule, history, retention and storage prefix. Publish a
  restore manifest only after verifying the stored archive's SHA-256.

## Checks before pushing

Run the checks on your machine before you push: `pnpm run test:studio` and the Python suites for what you changed (`.github/workflows/ci.yml` lists them all). Keep a pull request as a draft while you iterate, since hosted checks skip drafts, and mark it ready once the local checks pass. Push finished work together: every push to a ready pull request runs the full suite again, and hosted minutes are limited.

# Working copy and public repository

This project lives in two repositories. Maintainers develop in a private working copy, which also carries one installation's own material. The open source project at `https://github.com/Gathered-Type/gathered-type-marketing` is generated from that working copy by an export, so each update arrives there as a snapshot. Run `git remote get-url origin` to see which one you are in.

- Write each feature or fix once, in the working copy, in a form that is safe to publish: generic behavior in shared code, installation-specific material only in the installation pack, and invented examples in tests, fixtures, help text and comments.
- Do not develop in a checkout of the public repository. The next export replaces its tracked files, so a change made only there is lost. Make the change in the working copy and publish it from there.
- This describes how the maintainers work. In your own installation or fork, change the code freely.
