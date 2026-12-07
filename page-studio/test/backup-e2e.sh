#!/usr/bin/env bash
# Use a local MinIO server image to exercise both backup kinds and restores.
set -euo pipefail
cd "$(dirname "$0")/../.."

: "${BACKUP_TEST_S3_IMAGE:?Set BACKUP_TEST_S3_IMAGE to a local MinIO image}"
fixture_root=$(mktemp -d "${TMPDIR:-/tmp}/studio-backup-e2e.XXXXXXXX")
prefix="${BACKUP_TEST_PREFIX:-studio-backup-e2e}-$$"
studio_image="${BACKUP_TEST_STUDIO_IMAGE:-$prefix-studio:local}"
mysql_image=$(sed -n 's/^ARG MYSQL_CLIENT_IMAGE=//p' page-studio/Dockerfile)

cleanup() {
  docker rm -f "$prefix-test" "$prefix-rollback" "$prefix-init" "$prefix-ghost" "$prefix-bridge" "$prefix-s3" >/dev/null 2>&1 || true
  docker volume rm "$prefix-content" "$prefix-ghost-data" "$prefix-bridge-data" "$prefix-s3-data" >/dev/null 2>&1 || true
  docker network rm "$prefix" >/dev/null 2>&1 || true
  if [[ -z "${BACKUP_TEST_STUDIO_IMAGE:-}" ]]; then
    docker image rm "$studio_image" >/dev/null 2>&1 || true
  fi
  rm -rf -- "$fixture_root"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if [[ -z "${BACKUP_TEST_STUDIO_IMAGE:-}" ]]; then
  docker build -f page-studio/Dockerfile -t "$studio_image" .
fi

docker network create --internal "$prefix" >/dev/null
for suffix in content s3-data; do
  docker volume create "$prefix-$suffix" >/dev/null
done
# The two source databases are disposable and need no restart persistence.
for suffix in ghost-data bridge-data; do
  docker volume create --driver local --opt type=tmpfs --opt device=tmpfs \
    --opt o=size=512m "$prefix-$suffix" >/dev/null
done
docker run -d --name "$prefix-s3" --network "$prefix" --network-alias backup-fixture-s3 \
  -v "$prefix-s3-data:/data" -e MINIO_ROOT_USER=backup-fixture-user \
  -e MINIO_ROOT_PASSWORD=backup-fixture-password "$BACKUP_TEST_S3_IMAGE" server /data >/dev/null
for kind in ghost bridge; do
  database=story_database
  if [[ "$kind" == bridge ]]; then database=dispatch_database; fi
  docker run -d --name "$prefix-$kind" --network "$prefix" --network-alias "backup-fixture-$kind" \
    -v "$prefix-$kind-data:/var/lib/mysql" -e "MYSQL_ROOT_PASSWORD=fixture-root-$kind" \
    -e "MYSQL_DATABASE=$database" "$mysql_image" >/dev/null
done
for kind in ghost bridge; do
  for ((attempt=0; attempt<180; attempt++)); do
    if docker exec "$prefix-$kind" sh -eu -c \
      'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql --host=127.0.0.1 --user=root -NBe "SELECT 1"' >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done
  if ((attempt == 180)); then
    docker logs --tail=30 "$prefix-$kind" >&2
    exit 1
  fi
done

docker cp "$prefix-ghost:/usr/bin/mysql" "$fixture_root/mysql"
docker cp -L "$prefix-ghost:/usr/lib64/libncurses.so.6" "$fixture_root/libncurses.so.6"
awk '
  /python3 - "\$ARCHIVE" "\$REPORT" <<.PY./ { found = 1 }
  found && /^   ```/ { closed = 1; exit }
  found { sub(/^   /, ""); print }
  END { if (!closed) exit 1 }
' docs/self-hosting.md > "$fixture_root/verify-files.sh"
chmod 755 "$fixture_root"

docker run --rm --name "$prefix-init" --network none --user 0 --entrypoint chown \
  -v "$prefix-content:/fixture-content" "$studio_image" node:node /fixture-content
docker run --rm --name "$prefix-test" --network "$prefix" --memory 320m --entrypoint node \
  -e BACKUP_TEST_REVIEW_ONLY -v "$fixture_root:/fixture:ro" -v "$PWD/page-studio/test/backup-e2e.mjs:/app/backup-e2e.mjs:ro" \
  -v "$prefix-content:/fixture-content" -v "$prefix-content:/var/lib/ghost/content:ro" \
  "$studio_image" /app/backup-e2e.mjs


if [[ -n "${BACKUP_TEST_ROLLBACK_IMAGE:-}" ]]; then
  docker run --rm --name "$prefix-rollback" --network "$prefix" --memory 192m --entrypoint node \
    -v "$PWD/page-studio/test/backup-rollback.mjs:/app/backup-rollback.mjs:ro" \
    "$BACKUP_TEST_ROLLBACK_IMAGE" /app/backup-rollback.mjs
fi
