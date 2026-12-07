#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
smoke_python=${SMOKE_PYTHON:-python3}
"$smoke_python" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 12) else "The Compose smoke test requires Python 3.12 or later.")'
scratch=$(mktemp -d "${TMPDIR:-/tmp}/marketing-compose-smoke.XXXXXXXX")
project="marketing-compose-smoke-$$"
envfile="$scratch/stack.env"
compose() { docker compose --parallel 1 --project-name "$project" --env-file "$envfile" "$@"; }
cleanup() {
  if [[ -f "$envfile" ]]; then
    compose down --volumes --remove-orphans
    for service in ghost contests page-studio proxy; do
      docker image rm "$project-$service" >/dev/null 2>&1 || true
    done
  fi
  rm -rf -- "$scratch"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

node scripts/prepare-installation.mjs "$scratch/installation.json"
title=$(node -p 'require(process.argv[1]).name' "$scratch/installation.json")
namespace=$(node -p 'require(process.argv[1]).namespace' "$scratch/installation.json")
read -r http_port mail_port < <("$smoke_python" - <<'PY'
import socket
with socket.socket() as http, socket.socket() as mail:
    http.bind(('127.0.0.1', 0))
    mail.bind(('127.0.0.1', 0))
    print(http.getsockname()[1], mail.getsockname()[1])
PY
)
origin="http://localhost:$http_port"
{
  printf 'BRAND_NAME=%s\nLOCAL_PORT=%s\nMAIL_PORT=%s\nPUBLIC_ORIGIN=%s\n' "$title" "$http_port" "$mail_port" "$origin"
  for name in GHOST_DB_PASSWORD GHOST_DB_ROOT_PASSWORD GHOST_CONNECTOR_KEY; do
    printf '%s=%s\n' "$name" "$(openssl rand -hex 24)"
  done
} > "$envfile"
compose up --build -d --wait --wait-timeout 240
curl -fsS --max-time 15 "$origin/" >/dev/null
curl -fsS --max-time 15 "$origin/admin/" > "$scratch/admin.html"
grep -F "<title>$title</title>" "$scratch/admin.html"
curl -fsS --max-time 15 "$origin/_${namespace}/healthz"
curl -fsS --max-time 15 "http://localhost:$mail_port/api/v1/messages"
# Apply the documented marker setup to the freshly initialized Ghost site.
awk '
  /^# Bind the Ghost content volume$/ { found = 1 }
  found && /^```$/ { closed = 1; exit }
  found { print }
  END { if (!closed) exit 1 }
' docs/self-hosting.md > "$scratch/bind-content.sh"
GHOST_CONTAINER="$(compose ps -q ghost)" GHOST_DB_CONTAINER="$(compose ps -q ghost-db)" \
  GHOST_DATABASE=ghost bash "$scratch/bind-content.sh"
compose exec -T ghost-db sh -eu -c \
  'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql --protocol=socket --user=root --batch --skip-column-names ghost --execute "$1"' \
  sh "SELECT id, value FROM settings WHERE \`key\` = 'active_theme'" |
  compose exec -T page-studio node --input-type=module -e '
    import assert from "node:assert/strict";
    import { readFileSync } from "node:fs";
    import { contentAvailability, mountedContentIdentity, startContentArchive } from "./backup-content.mjs";
    const [id, value] = readFileSync(0, "utf8").trim().split("\t");
    assert.equal(await contentAvailability(), "ready");
    assert.ok(await mountedContentIdentity({ id, value }));
    const stream = startContentArchive(new AbortController().signal);
    try {
      for await (const chunk of stream.body) void chunk;
      const report = stream.report();
      assert.equal(report.skipped.bundled_theme, 2);
      assert.ok(!report.skipped.unreadable);
      console.log(`Fresh Ghost mount verified read-only against its actual database. The capture has ${report.fileCount} stable files.`);
    } finally { await stream.close(); }
  '
compose exec -T ghost tar -C /var/lib/ghost/current/content/themes/source -cf - . > "$scratch/ghost-source.tar"
SOURCE_THEME_ARCHIVE="$scratch/ghost-source.tar" MARKETING_THEME_OUTPUT="$scratch/theme" "$smoke_python" page-studio/build-theme.py
test -s "$scratch/theme/$namespace-source.zip"
printf 'Compose smoke passed for %s: homepage, admin, Contacts, Mailpit and theme.\n' "$namespace"
