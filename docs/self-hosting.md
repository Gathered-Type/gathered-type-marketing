# Self-host on your domain

Use a dedicated Docker Compose project on a host with a reverse proxy.
Upgrade the Compose files and Dockerfiles together. Application images use the
repository root as the build context. Replace older per-service contexts before
rebuilding. If your Contacts health check uses the retired alias, update it to
`/_gathered-type/healthz` before restarting the stack. Start from `compose.yaml` and apply `compose.production.yaml` second. Use a new project and fresh secrets for production. Keep the env file private.

## Upgrade an existing installation

### Move MySQL 8.0 to 8.4 LTS

This release pins the official MySQL 8.4.13.1 image for Ghost®, the optional
SES bridge and Page Studio’s dump client. The binaries report 8.4.13. Rebuild
Page Studio and regenerate any SES overlay before upgrading. Check the merged
Compose model for older image overrides.

1. Check [upgrade prerequisites](https://dev.mysql.com/doc/refman/8.4/en/upgrade-prerequisites.html)
   on each server. Resolve any accounts still using
   [mysql_native_password](https://dev.mysql.com/doc/refman/8.4/en/native-pluggable-authentication.html)
   before cutover. MySQL 8.4 disables that plugin by default.
2. Rehearse the [upgrade](https://dev.mysql.com/doc/refman/8.4/en/upgrade-paths.html)
   on isolated copies with outbound mail disabled. During maintenance, pause
   writers and capture both databases if the bridge is installed. Include the
   Studio state schema, Ghost files, Contacts ledger, configuration and prior
   images. Verify the backups. Shut down MySQL cleanly and retain cold copies
   of its volumes before starting 8.4.
3. Start the databases first. Verify the version, application logins and row
   counts. Restart the applications, check Ghost Admin, the bridge and Contacts,
   and rehearse a fresh backup and restore before reopening traffic.
4. For rollback, stop writers and the new servers. Restore the previous images
   and settings with the untouched 8.0 copies. Never start 8.0 against an
   upgraded data directory. Reconcile any new writes before reverting.

### Contacts and reporting

Update forms and API clients that submit phone numbers to Contacts. Send the
complete number starting with `+` and its country code, including for domestic
numbers. For example, send `+1 202 555 0142`. Existing contact records require
no edits.

If you have download history, record its reporting time zone before replacing
your Contacts container. Run this command with the previous deployment's Compose
files and project name to print the zone:

```sh
docker compose exec -T contests python - <<'PYTHON'
import campaigns

zone = next(value for value in vars(campaigns).values()
            if isinstance(value, campaigns.ZoneInfo))
print(zone.key)
PYTHON
```

Set `CONTACTS_REPORTING_TIME_ZONE` in the new Compose environment file to the
printed value. Keep that value on subsequent upgrades and restores. Contacts
checks the setting against the SQLite ledger before it serves requests. A
database with history from a previous version requires the setting on its
first upgrade. Fresh installations use UTC unless you set a different IANA time
zone before starting. Use the exact recorded name, including its spelling.
Contacts rejects another name even if it follows identical rules.

### Start reporting in a different time zone

Existing totals retain their original calendar dates. To start a history in
another zone, stop Contacts and back up its SQLite database. Keep the original
Contacts volume and its time zone for historical exports. In the Compose
configuration for `contests`, replace the source of the `/data` mount with a
new named volume and declare that volume under the top-level `volumes` key.
Set `CONTACTS_REPORTING_TIME_ZONE` to the new IANA name, then recreate Contacts.
The new volume starts with empty Contacts data, including signups and campaign
settings. When restoring the old volume, also restore its original zone.

## Configure the host

1. Set `PRODUCTION_ORIGIN` to the exact HTTPS origin for your publication, such as `https://books.example.com`. Set `LOCAL_PORT` to an unused loopback port.
2. Set `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, and `SMTP_FROM` for member login links, staff invites, and other transactional email. The default is STARTTLS on port 587. Set `SMTP_SECURE=true` for implicit TLS when your provider uses port 465. Verify your sender and required DNS records with your provider. [Ghost mail configuration](https://docs.ghost.org/config#mail)
3. Terminate HTTPS at your host proxy, preserve the original Host header, and overwrite `X-Forwarded-For` with the visitor IP. Keep the Compose proxy on loopback and enforce the publication hostname at the host proxy. For example, inside an existing TLS nginx server block use:

   ```nginx
   location / {
       proxy_set_header Host $host;
       proxy_set_header X-Forwarded-For $remote_addr;
       proxy_read_timeout 170s;
       proxy_pass http://127.0.0.1:2368;
       client_max_body_size 50m;
   }
   ```

4. Start Compose, create the owner account, upload the landing theme, and test a member signup against your SMTP inbox.

   ```sh
   docker compose -p orchard-production --env-file .env.production \
     -f compose.yaml -f compose.production.yaml up --build -d --wait --wait-timeout 240
   ```

Back up MySQL, Ghost content, Contacts SQLite, and the private configuration. Take a consistent SQLite backup with the service stopped or SQLite's backup API. Keep the connector key with your private backup for future restores.

## Send newsletters

Ghost uses a bulk API for newsletter sending. In Ghost Admin, open **Settings → Email newsletter**, enable newsletter sending, and open **Mailgun settings**. Enter your verified Mailgun domain, the region used by that domain, and the Mailgun API key. Then create an email draft, send a test email to an approved recipient, and check delivery before choosing the actual subscribers. [Ghost's bulk email requirements](https://docs.ghost.org/faq/mailgun-newsletters)

The optional [Gathered Type SES Bridge](../ghost-ses-kit/) documents a community Mailgun-compatible bridge for Amazon SES. Its provisioning commands are for a standalone deployment. Its source release includes the pinned upstream bridge, license, and build recipe.

## Add Contacts integrations

The production overlay exposes only public forms, the separately authenticated ebook aggregate export, and normal Ghost/Studio pages. The administrative Contacts feeds remain internal to the Compose network.

For Ghost-page download gates, create a custom integration in Ghost Admin and set `LANDING_DOWNLOADS_ADMIN_KEY` to its Admin API key. Enable the appropriate membership controls on your Ghost page. For independent website campaigns, follow the [Contacts registry and embedding guide](../contests/README.md). Set both Turnstile keys when enabling Turnstile. Choose the optional Ghost newsletter associated with website signups using `LANDING_NEWSLETTER_NAME`.

For Gathered Type Insights, set `LANDING_DOWNLOADS_EXPORT_TOKEN` to a separate random value of 32 or more characters. Use your publication origin and `/_gathered-type/analytics/ebook-downloads`. Give Insights only the separate bearer token. The date parameters `from` and `to` are inclusive YYYY-MM-DD dates in the Contacts reporting time zone. The response names that zone in `timeZone`.

## Database backups

Sign in to Ghost Admin as the Owner or an Administrator. On **Home**, open
**Backups**, then use **Database backups** to choose Off, Daily, Weekly or
Monthly and how many sets to keep (2–365). The defaults are Monthly and 12.
A saved retention of one is raised to two for both backup kinds. A configured installation
without a successful run is due immediately. Page Studio checks at startup
and about once an hour. After a failed scheduled attempt it waits at least six
hours. **Back up now** runs independently of the schedule or retry wait. The
settings page shows storage status, the next due time, the last success and
failure, and ten recent runs. You can bookmark this Page Studio URL and open it
directly with your Ghost session. Leaving the page lets the backup finish.

Page Studio backs up Ghost’s MySQL database and, if connected, the companion
mail bridge’s separate MySQL database. The same timestamp identifies every
database in a run. Each database has its own InnoDB snapshot. The two servers
take their snapshots independently. A run succeeds when all of its objects are
uploaded and their sizes verified. If one fails, previously completed objects
are preserved. Retention keeps the newest complete sets whose object
identities match Studio's receipts. The new set and the previous complete
verified set are both protected from pruning. Objects without a receipt
remain unmanaged. A retention error is reported separately from the
backup result.

Use the separate [Ghost files schedule](#ghost-files-backups) on the same
page to protect the content volume. Keep separate private, off-server copies
of Contacts SQLite, runtime configuration, credentials and other services’
files. Record the application image versions with the backups.

### Configure storage and MySQL

1. Create a dedicated private R2 bucket. Leave public access and public custom
   domains disabled. Under **Manage API Tokens**, create an **Object Read &
   Write** token scoped only to this bucket. Store the key and secret in the
   deployment’s private environment. Use a different bucket from public media.
   An optional bucket lock can protect recent backups against deletion by the
   application; older objects remain subject to the Studio retention setting
   once the lock expires. Keep the R2 incomplete multipart upload lifecycle
   rule for abrupt container exits. [R2 authentication](https://developers.cloudflare.com/r2/api/tokens/),
   [R2 bucket locks](https://developers.cloudflare.com/r2/buckets/bucket-locks/),
   [R2 uploads](https://developers.cloudflare.com/r2/objects/upload-objects/).
2. Set these environment variables on Page Studio and recreate that service.
   The supplied Compose file forwards the variables from its environment.
   Without all four required S3 variables, automatic and manual backups are
   disabled. The storage endpoint should use HTTPS. The production overlay
   gives Studio network egress. The base local stack uses an internal network,
   so use a local S3 stand-in there.

   | Variable | Value |
   | --- | --- |
   | `BACKUP_S3_ENDPOINT` | R2’s S3 endpoint, for example `https://<account>.r2.cloudflarestorage.com` |
   | `BACKUP_S3_BUCKET` | Dedicated private bucket name |
   | `BACKUP_S3_ACCESS_KEY_ID` | Bucket-scoped R2 access key ID |
   | `BACKUP_S3_SECRET_ACCESS_KEY` | Bucket-scoped R2 secret access key |
   | `BACKUP_S3_REGION` | Optional, defaults to `auto` |
   | `BACKUP_S3_PREFIX` | Optional, defaults to `gathered-type-marketing`. Use a distinct prefix per installation |
   | `BACKUP_MYSQL_GHOST_USER`, `BACKUP_MYSQL_GHOST_PASSWORD` | Dedicated Ghost MySQL backup account |
   | `BACKUP_MYSQL_GHOST_HOST`, `BACKUP_MYSQL_GHOST_PORT`, `BACKUP_MYSQL_GHOST_DATABASE` | Compose sets host `ghost-db` and database `ghost`. The port defaults to 3306 |
   | `BACKUP_MYSQL_STATE_DATABASE` | Optional name of the separate Studio schema on the Ghost MySQL server. Defaults to `marketing_backups` |
   | `BACKUP_MYSQL_BRIDGE_HOST`, `BACKUP_MYSQL_BRIDGE_PORT`, `BACKUP_MYSQL_BRIDGE_DATABASE`, `BACKUP_MYSQL_BRIDGE_USER`, `BACKUP_MYSQL_BRIDGE_PASSWORD` | Set on Page Studio when backing up an optional MySQL mail bridge. The port defaults to 3306. Supply all other bridge values together |

3. Use a MySQL administrative session inside each database container to
   provision the account. Replace the sample password before running the SQL.
   Existing accounts keep their passwords and SSL requirements when this
   SQL is reapplied. Use a different password on each server and pass the account values
   to Page Studio. Restrict the account’s host pattern to the Studio network
   where its addressing is stable. The sample `%` works with changing Docker
   addresses on an isolated network with no published MySQL ports.

   On the Ghost MySQL server, using the Compose schema names:

   ```sql
   -- Ghost backup account
   CREATE DATABASE IF NOT EXISTS `marketing_backups` CHARACTER SET utf8mb4;
   CREATE USER IF NOT EXISTS 'example_ghost_backup'@'%' IDENTIFIED BY 'REPLACE_WITH_GHOST_PASSWORD' REQUIRE SSL;
   GRANT SELECT, SHOW VIEW, TRIGGER, EVENT ON `ghost`.* TO 'example_ghost_backup'@'%';
   GRANT SHOW_ROUTINE ON *.* TO 'example_ghost_backup'@'%';
   GRANT CREATE, SELECT, INSERT, UPDATE ON `marketing\_backups`.* TO 'example_ghost_backup'@'%';
   ```

   If you use the bundled Gathered Type SES Bridge, use its `ghost_ses` schema on the bridge
   server. For another bridge, substitute its actual database name:

   ```sql
   -- Bridge backup account
   CREATE USER IF NOT EXISTS 'example_ses_backup'@'%' IDENTIFIED BY 'REPLACE_WITH_BRIDGE_PASSWORD' REQUIRE SSL;
   GRANT SELECT, SHOW VIEW, TRIGGER, EVENT ON `ghost\_ses`.* TO 'example_ses_backup'@'%';
   GRANT SHOW_ROUTINE ON *.* TO 'example_ses_backup'@'%';
   ```

   Studio initializes its settings and history tables in the dedicated schema.
   Listeners and both connections stay on the private Docker network; only
   Studio needs outbound HTTPS to the bucket. The bundled setup encrypts MySQL
   transport with the servers’ self-generated certificates and trusts Docker
   network isolation for server identity. Studio writes settings and history
   only to its separate schema. Grant the four schema privileges and the
   global privilege directly to the backup account. Before dumping, Studio
   checks these grants so hidden objects cannot be mistaken for an empty
   schema. MySQL accepts `SHOW_ROUTINE` only `ON *.*` and rejects schema-level
   scope with ERROR 3619. On the bundled server defaults, escape underscores in
   schema names in `GRANT ... ON`, as in the state and bridge examples, so the grant names
   one database. [MySQL privileges](https://dev.mysql.com/doc/refman/8.4/en/privileges-provided.html).

4. Build the Page Studio image. It uses Oracle MySQL 8.4 `mysqldump` and checks
   its release series against each server at runtime. Use the optional
   `MYSQL_CLIENT_IMAGE` Docker build argument to select an official, pinned
   MySQL image matching the newer server series when upgrading. Rehearse a
   dump and restore before a MySQL series upgrade. Take a backup before
   deployment and avoid running dumps while migrations or other DDL change the
   source tables. The dump streams through gzip into multipart storage with a
   60-minute limit. [MySQL dump options and privileges](https://dev.mysql.com/doc/refman/8.4/en/mysqldump.html),
   [MySQL upgrade paths](https://dev.mysql.com/doc/refman/8.4/en/upgrade-paths.html).

### Restore a database backup

1. Start with a private test stack on the MySQL and application versions
   recorded with the backup. Stop clients that write to the target databases,
   including Ghost, the bridge and Page Studio. Disable email sends, scheduled
   events and feedback workers in the rehearsal. Keep the original volumes and
   take a separate copy of any existing target data before changing it.
2. In the R2 dashboard, download the matching UTC timestamp’s objects from the
   private bucket. Names look like `<prefix>/ghost-20281205T180000Z.sql.gz`.
   With a bridge, use the same timestamp for both objects. A timestamp with
   only one object may come from a failed run and cannot recover both services.
   Keep downloads private. Run `gzip -t -- <file>.sql.gz` on each file; a
   nonzero exit means stop and select another copy.
3. Provision a dedicated, fresh MySQL server or container for each restore.
   Pausing the event scheduler pauses events for **every database on that
   MySQL server**. If the destination is shared, restore and verify in an
   isolated container first, then arrange a separate migration with the
   database administrator. The commands below refuse a server with other
   application schemas. Create the empty target database with the original
   name, character set and collation. Recreate the usual application
   accounts and any custom definer accounts from the private deployment
   configuration. Use the target container's **local MySQL root** account
   over its Unix socket. A database-level `ALL` grant cannot restore triggers
   under the MySQL 8.4 binary logging defaults or reliably recreate objects
   with a privileged definer such as `root@%`. Keep
   `log_bin_trust_function_creators` off. The command uses the
   `MYSQL_ROOT_PASSWORD` already set in the target container's environment.
   [MySQL binary logging and stored objects](https://dev.mysql.com/doc/refman/8.4/en/stored-programs-logging.html).

   Save the Bash block below as `restore-mysql.sh`. Set `DB_CONTAINER` to the
   fresh MySQL container name, `DB_NAME` to its database name, `DUMP_FILE` to the
   downloaded gzip path on the host, and `CHECK_TABLE` to a representative base
   table, such as `posts` for Ghost. Confirm the container and database names
   before running it with Bash. Run it separately for each database, using
   the matching file and that database's target details. It stops on error
   and keeps the event scheduler off across restarts, even when the dump
   recreates enabled events.

   ```bash
   # MySQL restore commands
   set -euo pipefail
   : "${DB_CONTAINER:?Set DB_CONTAINER to the fresh MySQL container}"
   : "${DB_NAME:?Set DB_NAME to the original database name}"
   : "${DUMP_FILE:?Set DUMP_FILE to the downloaded SQL gzip file}"
   : "${CHECK_TABLE:?Set CHECK_TABLE to a representative base table}"
   case "$CHECK_TABLE" in *[!a-zA-Z0-9_]*) echo "Use a simple table name for CHECK_TABLE." >&2; exit 1;; esac

   mysql_restore() {
     docker exec -i "$DB_CONTAINER" sh -eu -c \
       'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql --protocol=socket --user=root --default-character-set=utf8mb4 "$@"' \
       sh --database="$DB_NAME" "$@"
   }

   gzip -t -- "$DUMP_FILE"
   target_has_objects=$(mysql_restore --batch --skip-column-names <<'SQL'
   SELECT EXISTS(SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE())
       OR EXISTS(SELECT 1 FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = DATABASE())
       OR EXISTS(SELECT 1 FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = DATABASE())
       OR EXISTS(SELECT 1 FROM information_schema.EVENTS WHERE EVENT_SCHEMA = DATABASE());
   SQL
   )
   if [ "$target_has_objects" != "0" ]; then
     echo "The target database is not empty. Stop and check the container and database name." >&2
     exit 1
   fi
   server_has_other_schemas=$(mysql_restore --batch --skip-column-names <<'SQL'
   SELECT EXISTS(SELECT 1 FROM information_schema.SCHEMATA
     WHERE SCHEMA_NAME NOT IN ('information_schema', 'mysql', 'performance_schema', 'sys', DATABASE()));
   SQL
   )
   if [ "$server_has_other_schemas" != "0" ]; then
     echo "Use a dedicated MySQL server. Pausing its scheduler affects every database." >&2
     exit 1
   fi

   mysql_restore --execute="SET PERSIST event_scheduler = OFF;"
   test "$(mysql_restore --batch --skip-column-names --execute="SELECT @@GLOBAL.event_scheduler;")" = OFF
   gzip -dc -- "$DUMP_FILE" | mysql_restore
   test "$(mysql_restore --batch --skip-column-names --execute="SELECT @@GLOBAL.event_scheduler;")" = OFF

   mysql_restore --table <<'SQL'
   SHOW FULL TABLES;
   SELECT DEFAULT_CHARACTER_SET_NAME, DEFAULT_COLLATION_NAME
     FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = DATABASE();
   SELECT TABLE_NAME, COLUMN_NAME, CHARACTER_SET_NAME, COLLATION_NAME
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND CHARACTER_SET_NAME IS NOT NULL
     ORDER BY TABLE_NAME, ORDINAL_POSITION;
   SELECT ROUTINE_TYPE, ROUTINE_NAME, DEFINER
     FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = DATABASE();
   SHOW TRIGGERS;
   SELECT EVENT_NAME, STATUS, DEFINER, LAST_EXECUTED
     FROM information_schema.EVENTS WHERE EVENT_SCHEMA = DATABASE();
   SQL
   mysql_restore --execute="SELECT COUNT(*) AS restored_rows FROM \`$CHECK_TABLE\`;"
   ```

   Compare the tables and views, representative row counts and records,
   routines, triggers, event definitions and statuses, character sets, and
   collations with the recovery point. Confirm that listed definers exist on
   the target, expected events have no `LAST_EXECUTED` time, and multilingual
   text displays correctly. Leave events off for the rehearsal. For a real
   recovery, if the intended configuration is `ON`, re-enable events only
   after **both** databases and the application checks below pass. On each
   target where events should run:

   ```bash
   # MySQL resume events commands
   docker exec -i "$DB_CONTAINER" sh -eu -c \
     'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql --protocol=socket --user=root' <<'SQL'
   RESET PERSIST IF EXISTS event_scheduler;
   SET GLOBAL event_scheduler = ON;
   SELECT @@GLOBAL.event_scheduler;
   SQL
   ```

   [MySQL SQL-format restore](https://dev.mysql.com/doc/refman/8.4/en/reloading-sql-format-dumps.html) ·
   [MySQL event scheduler configuration](https://dev.mysql.com/doc/refman/8.4/en/events-configuration.html).

4. After the databases are restored, [restore the Ghost content volume](#restore-a-ghost-files-backup)
   from a corresponding recovery point. Restore Contacts SQLite and private configuration
   from their own backups. In a fresh deployment, recreate the separate
   Studio state schema and choose the schedule again. Start the services with
   external side effects disabled for the rehearsal.
5. Compare representative post, page and member counts and recent records with
   the recovery point. Sign in as staff, open a published page and check an
   uploaded image, preview an email and confirm the bridge’s expected message
   and suppression records using the local interface or read-only queries.
   Check service health and logs for restore or migration errors before
   switching traffic or re-enabling email. Record the restored UTC timestamp
   and verification results privately.

### Ghost files backups

On the same **Backups** page, choose a separate schedule and retention for
**Ghost files backups**. The default is Off with three backup sets kept.
The files retention range is 2–365. You can run it manually while the
schedule is Off. Both kinds use the same
job lock, and a failed database run and a failed files run have separate
results and retry timing. A files run can take up to six hours.

Mount the existing Ghost content volume in Page Studio as
`ghost-content:/var/lib/ghost/content:ro`. The base Compose file includes the
mount and the production overlay inherits it. Keep Ghost's existing writable
mount. Studio runs as the container's `node` user and needs read access to the
content. The page reports the files backup as unconfigured if there is no
read-only mount. It uses the same private bucket and MySQL state account as
the database backup. A custom remote storage adapter's objects need their own
backup. [Ghost configuration](https://docs.ghost.org/config).

#### Bind the Ghost content volume

Bind the mount before enabling files backups and after restoring or
replacing the Ghost database or content volume. Use the running Ghost
container that owns the writable content volume and its own MySQL
container. The marker is the ID of Ghost's active-theme setting row.
Studio checks that ID, the content layout and the active theme. This
catches an unrelated or empty mount. A deliberate copy of the volume with
the marker and active theme can also pass. The bundled
Docker image links Source and Casper to its installed themes. Studio
recognizes those exact links without reading their targets. A fresh site
can pass with its bundled theme and no uploads. Changing
the active theme keeps the binding.

Set `GHOST_CONTAINER` and `GHOST_DB_CONTAINER` to those container names
or IDs. For the bundled Compose stack, use `docker compose ps -q ghost`
and `docker compose ps -q ghost-db` with your usual Compose options.
Set `GHOST_DATABASE` if the database name differs from `ghost`. Run this
block in Bash. It uses the MySQL container's existing root password.

```bash
# Bind the Ghost content volume
set -euo pipefail
: "${GHOST_CONTAINER:?Set the running Ghost container}"
: "${GHOST_DB_CONTAINER:?Set its MySQL container}"
marker=$(docker exec "$GHOST_DB_CONTAINER" sh -eu -c \
  'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql --protocol=socket --user=root \
    --batch --skip-column-names --database="$1" --execute="$2"' \
  sh "${GHOST_DATABASE:-ghost}" "SELECT id FROM settings WHERE \`key\` = 'active_theme'")
printf '%s\n' "$marker" | docker exec -i --user node "$GHOST_CONTAINER" node -e '
  const fs = require("node:fs");
  const id = fs.readFileSync(0, "utf8").trim();
  if (!/^[0-9a-f]{24}$/.test(id)) throw new Error("Ghost has no valid active-theme setting ID.");
  const { O_WRONLY, O_CREAT, O_TRUNC, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  const fd = fs.openSync("/var/lib/ghost/content/.studio-content-id",
    O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW | O_NONBLOCK, 0o644);
  try { fs.writeFileSync(fd, id + "\n"); }
  finally { fs.closeSync(fd); }
'
```

#### What the archive includes

An archive includes these paths relative to the content volume:

- `images/`, `media/` and `files/` for Ghost's local uploads. Ghost
  regenerates the responsive variants under `images/size/` on demand.
  [Ghost responsive images](https://ghost.org/changelog/responsive-image-sizes/).
- `themes/` for installed themes, excluding `node_modules`, `.git`,
  `.cache` and `logs` within themes.
- `settings/routes.yaml`, `settings/redirects.yaml` and
  `settings/redirects.json` when present.

Other top-level paths are excluded, including logs, caches, temporary
exports, app data, and local databases under `data/`. The archive skips
database-like files such as SQL dumps and SQLite journals, as well as
symlinks and special files. Each hard-linked path is stored as an ordinary
file. The restore creates separate copies. Paths longer than 4,000 UTF-8
bytes, directories at depth 64 or deeper, and names that cannot round-trip safely
as UTF-8 ZIP paths are skipped. The run shows a skip count, and the manifest
breaks it down by reason with up to 25 relative name examples. A skipped
directory can represent an entire subtree.

A permission or read error, a directory that disappears between discovery
and opening, or a missing read-only mount prevents publication. Absent
optional roots, policy exclusions and skips for individual changing files
are expected. A bound, readable site with zero stable files can qualify
if the only omissions are policy exclusions or bundled theme links. The
shrink guard still applies to that archive. A directory renamed after
Studio opens it is still traversed under its original name.
New files may be missed if their directory was already visited. Schedule
backups during a quiet period and review skips before choosing a recovery
point.

The format is stored ZIP64. Images, audio and video are typically already
compressed, so Studio avoids spending CPU recompressing them. The archive
streams directly to storage in 32 MiB multipart chunks, up to 10,000 parts
or 312.5 GiB. The writer limits its index to 50,000 entries and an estimated
8 MiB of directory records. In a 250,000-file input fixture, the Python
writer reached about 29 MiB resident before hitting the index limit.
A file that changes midstream is omitted from the central directory.
Streaming readers such as piped `bsdtar` can surface its provisional bytes.
Download the ZIP and use the seekable restore procedure below.

Look for a matching `.zip` and `.json` pair within one run directory under
`<prefix>/ghost-content/`. Each run directory has a unique ID. The two
filenames share a UTC timestamp, for example `content-20281205T180000Z.zip`
and `content-20281205T180000Z.json`. Studio verifies the stored ZIP's size and
SHA-256 by streaming it back before publishing the JSON report. If
verification or report publication fails, the ZIP may be present alone.
Choose a complete pair for restore.

#### Retention and incomplete uploads

When a verified capture has **more than 50% fewer stable files or file
bytes** than the last accepted capture, Studio stores the new pair and
pauses files pruning. The Backups page displays the hold. Repeated smaller
captures keep the hold. After checking that the deletion was expected,
choose **Accept smaller backup and resume retention**. A later capture
that returns within range of the last accepted capture also resumes
pruning. The byte comparison uses the contents of stable files, excluding
ZIP overhead and provisional bytes. Older receipts without file-byte
metrics can still be compared by file count. If a capture fails on an
unreadable path, the admin history shows the first affected path relative
to the content volume.

Reserve the prefix for Studio as its sole writer. Retention verifies
recorded object identities and rechecks the two newest complete verified
sets before each deletion. It prunes oldest first. The Backups page shows
each run ID and marks receipt-backed sets as **Managed receipt** and
sets deleted by retention as **Pruned**. **Unmanaged** means Studio
confirmed a complete set in storage without a receipt. When Studio's
state schema is restored from an older copy, pairs that lost their receipts stay in
the bucket and disappear from Studio's list of managed backups. Runs
absent from that restored history no longer appear on the page. Find
those objects in the bucket and verify their files before restoring.
Studio never automatically deletes unmanaged objects. Before removing an
unmanaged set, confirm it has no managed receipt, match the run ID to the
exact ZIP and JSON keys in one run directory or to the database dumps that
share the timestamp, and verify the set using the applicable restore
procedure. With backups idle, delete only those exact keys by hand after
confirming that the set is no longer needed for recovery.

Studio checks for stranded multipart uploads on startup and before runs.
Under its shared job lock it sweeps matching database uploads older than
two hours and files uploads older than seven hours. Keep the bucket's
incomplete multipart lifecycle rule as a backstop. R2 applies a seven-day
rule by default. [R2 object lifecycles](https://developers.cloudflare.com/r2/buckets/object-lifecycles/).

### Restore a Ghost files backup

1. Choose a complete backup pair reasonably close to the database recovery
   point and download both objects to the same private directory. The
   two schedules capture independent recovery points. Read the JSON report
   and review skipped files before
   choosing the recovery point.
2. Set `ARCHIVE` to the absolute path of the downloaded ZIP and `REPORT`
   to the path of its matching JSON file. The following command uses Python
   3.11 or later to stream the ZIP and check its size and checksum.

   ```bash
   python3 - "$ARCHIVE" "$REPORT" <<'PY'
   import hashlib
   import json
   import sys
   from pathlib import Path

   archive, report = map(Path, sys.argv[1:])
   metadata = json.loads(report.read_text())
   if archive.name != f"content-{metadata['id']}.zip":
       sys.exit("Archive name does not match the report.")
   with archive.open("rb") as source:
       digest = hashlib.file_digest(source, "sha256").hexdigest()
   if archive.stat().st_size != metadata["bytes"] or digest != metadata["sha256"]:
       sys.exit("Archive size or SHA-256 does not match the report.")
   print(f"Verified {archive.name} ({metadata['fileCount']} files).")
   PY
   ```

3. Confirm Ghost's numeric UID and GID before stopping it. The bundled
   Compose stack uses the image's `node` account. You can check it with
   `docker compose exec ghost id node`. Stop Ghost and Page Studio with
   `docker compose stop ghost page-studio`. Keep the original volume intact.
   Use a new, empty named Docker volume as the restore target, and configure
   both services to use it after verification. Set `RESTORE_VOLUME` to that
   volume's name, `ARCHIVE` to the verified archive's absolute path,
   and `GHOST_UID` and `GHOST_GID` to the recorded numeric IDs.

   ```bash
   : "${RESTORE_VOLUME:?Set the new, empty Docker volume name}"
   : "${ARCHIVE:?Set the absolute path to the verified archive}"
   : "${GHOST_UID:?Set the numeric UID for Ghost}"
   : "${GHOST_GID:?Set the numeric GID for Ghost}"
   docker volume create "$RESTORE_VOLUME"
   docker run --rm --network none \
     --mount "type=volume,source=$RESTORE_VOLUME,target=/restore" \
     --mount "type=bind,source=$ARCHIVE,target=/backup.zip,readonly" \
     -e GHOST_UID -e GHOST_GID python:3.13-slim sh -euc '
       test -z "$(find /restore -mindepth 1 -maxdepth 1 -print -quit)"
       python3 -m zipfile -e /backup.zip /restore
       chown -R -- "$GHOST_UID:$GHOST_GID" /restore
     '
   ```

   Use the downloaded file with a seekable ZIP reader as above so extraction
   follows the central directory. For the supplied Compose files, add an
   override file with the volume declaration below and pass it after your
   usual Compose files. Compose then uses the recovered volume for Ghost
   and Page Studio. Use the same project and environment options used to
   stop the services.

   ```yaml
   volumes:
     ghost-content:
       external: true
       name: ${RESTORE_VOLUME:?Set the restored content volume name}
   ```

   Start Ghost in the restore environment. Check an uploaded image, an
   attachment, the active theme, a custom route and a redirect before
   switching traffic. [Bind the recovered volume](#bind-the-ghost-content-volume)
   to the restored database through the running Ghost container. Recreate
   Studio with its read-only mount to that volume.

Ghost is a trademark of Ghost Foundation - <https://ghost.org>
