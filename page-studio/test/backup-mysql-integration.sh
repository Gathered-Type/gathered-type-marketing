#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."

grant_runbook=${1:-docs/self-hosting.md}
export FIXTURE_BRIDGE_DATABASE=${2:-ghost_ses}
export FIXTURE_GHOST_USER=${3:-example_ghost_backup}
export FIXTURE_BRIDGE_USER=${4:-example_ses_backup}

scratch=$(mktemp -d "${TMPDIR:-/tmp}/studio-mysql-restore.XXXXXXXX")
prefix="$(basename "$scratch" | tr '[:upper:].' '[:lower:]-')"
ghost_source="$prefix-ghost-source"
bridge_source="$prefix-bridge-source"
ghost_restore="$prefix-ghost-restore"
bridge_restore="$prefix-bridge-restore"
cleanup() {
  docker rm -fv "$ghost_source" "$bridge_source" "$ghost_restore" "$bridge_restore" >/dev/null 2>&1 || true
  rm -rf -- "$scratch"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

image=$(sed -n 's/^ARG MYSQL_CLIENT_IMAGE=//p' page-studio/Dockerfile)
export FIXTURE_ROOT_PASSWORD=restore-fixture-root-only
export FIXTURE_GHOST_PASSWORD=restore-fixture-ghost-only
export FIXTURE_BRIDGE_PASSWORD=restore-fixture-bridge-only

root_mysql() {
  local container=$1
  shift
  docker exec -i "$container" sh -eu -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql --protocol=socket --user=root --default-character-set=utf8mb4 "$@"' sh "$@"
}
wait_mysql() {
  local container=$1
  for ((attempt=0; attempt<60; attempt++)); do
    if docker exec "$container" sh -eu -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql --host=127.0.0.1 --user=root -NBe "SELECT 1"' >/dev/null 2>&1; then
      return
    fi
    sleep 1
  done
  docker logs --tail=30 "$container" >&2
  return 1
}
start_mysql() {
  docker run -d --name "$1" -p 127.0.0.1::3306 -e "MYSQL_ROOT_PASSWORD=$FIXTURE_ROOT_PASSWORD" -e "MYSQL_DATABASE=$2" "$image" >/dev/null
}
extract_doc_block() {
  awk -v marker="   $1" '
    $0 == marker { found = 1 }
    found && $0 == "   ```" { closed = 1; exit }
    found { sub(/^   /, ""); print }
    END { if (!closed) exit 1 }
  ' "${2:-docs/self-hosting.md}"
}

extract_doc_block '# MySQL restore commands' > "$scratch/restore-mysql.sh"
extract_doc_block '# MySQL resume events commands' > "$scratch/resume-events.sh"
start_mysql "$ghost_source" ghost
start_mysql "$bridge_source" "$FIXTURE_BRIDGE_DATABASE"
wait_mysql "$ghost_source"
wait_mysql "$bridge_source"

export FIXTURE_GHOST_GRANTS="$scratch/ghost-grants.sql"
export FIXTURE_BRIDGE_GRANTS="$scratch/bridge-grants.sql"
extract_doc_block '-- Ghost backup account' "$grant_runbook" | sed "s/REPLACE_WITH_GHOST_PASSWORD/$FIXTURE_GHOST_PASSWORD/g" > "$FIXTURE_GHOST_GRANTS"
extract_doc_block '-- Bridge backup account' "$grant_runbook" | sed "s/REPLACE_WITH_BRIDGE_PASSWORD/$FIXTURE_BRIDGE_PASSWORD/g" > "$FIXTURE_BRIDGE_GRANTS"
root_mysql "$ghost_source" < "$FIXTURE_GHOST_GRANTS"
root_mysql "$bridge_source" < "$FIXTURE_BRIDGE_GRANTS"
echo "Applied the Ghost and bridge SQL blocks from $grant_runbook verbatim with fixture passwords"
# A repeat release must preserve the account already used by Page Studio.
sed "s/$FIXTURE_GHOST_PASSWORD/different-fixture-password/" "$FIXTURE_GHOST_GRANTS" | root_mysql "$ghost_source"
sed "s/$FIXTURE_BRIDGE_PASSWORD/different-fixture-password/" "$FIXTURE_BRIDGE_GRANTS" | root_mysql "$bridge_source"
echo "Repeated both grant blocks with different placeholders. The following checks use the original passwords."


seed_mysql() {
  root_mysql "$1" --database="$2" <<'SQL'
SET GLOBAL event_scheduler = OFF;
CREATE TABLE records (
  id INT PRIMARY KEY,
  title VARCHAR(50) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
  payload VARBINARY(16),
  seen TINYINT NOT NULL DEFAULT 0
) ENGINE=InnoDB;
CREATE TABLE event_audit (id INT AUTO_INCREMENT PRIMARY KEY) ENGINE=InnoDB;
CREATE DEFINER='root'@'%' TRIGGER mark_record BEFORE INSERT ON records
  FOR EACH ROW SET NEW.seen = 1;
CREATE DEFINER='root'@'%' VIEW restored_titles AS SELECT title FROM records;
CREATE DEFINER='root'@'%' PROCEDURE count_records() SELECT COUNT(*) FROM records;
CREATE DEFINER='root'@'%' FUNCTION fixture_number() RETURNS INT DETERMINISTIC NO SQL RETURN 42;
CREATE DEFINER='root'@'%' EVENT enabled_event ON SCHEDULE EVERY 1 SECOND ENABLE
  DO INSERT INTO event_audit VALUES (NULL);
INSERT INTO records (id, title, payload) VALUES (1, 'Résumé 🧪', X'00FF80');
SQL
}
seed_mysql "$ghost_source" ghost
seed_mysql "$bridge_source" "$FIXTURE_BRIDGE_DATABASE"

export FIXTURE_GHOST_PORT="$(docker port "$ghost_source" 3306/tcp | sed 's/.*://')"
export FIXTURE_BRIDGE_PORT="$(docker port "$bridge_source" 3306/tcp | sed 's/.*://')"
client_version=$(docker exec "$ghost_source" mysqldump --no-defaults --version | awk '{print $3}')
FIXTURE_CLIENT_VERSION="$client_version" node page-studio/test/backup-mysql-integration.mjs
dump_mysql() {
  docker exec -e "MYSQL_PWD=$3" "$1" mysqldump --no-defaults --protocol=TCP --ssl-mode=REQUIRED \
    --host=127.0.0.1 --port=3306 --user="$4" --single-transaction --quick --skip-lock-tables \
    --routines --events --triggers --hex-blob --default-character-set=utf8mb4 --no-tablespaces \
    --set-gtid-purged=OFF -- "$2" | gzip > "$scratch/$2-20281205T180000Z.sql.gz"
}
dump_mysql "$ghost_source" ghost "$FIXTURE_GHOST_PASSWORD" "$FIXTURE_GHOST_USER"
dump_mysql "$bridge_source" "$FIXTURE_BRIDGE_DATABASE" "$FIXTURE_BRIDGE_PASSWORD" "$FIXTURE_BRIDGE_USER"
docker rm -fv "$ghost_source" "$bridge_source" >/dev/null
start_mysql "$ghost_restore" ghost
start_mysql "$bridge_restore" "$FIXTURE_BRIDGE_DATABASE"
wait_mysql "$ghost_restore"
wait_mysql "$bridge_restore"

assert_sql() {
  local output
  output=$(root_mysql "$1" --database="$2" --batch --skip-column-names --execute="$3")
  if [ "$output" != "$4" ]; then
    printf 'Expected %s but got %s for %s\n' "$4" "$output" "$3" >&2
    return 1
  fi
}
verify_restore() {
  local container=$1 database=$2
  assert_sql "$container" "$database" "SELECT CONCAT_WS(',', @@GLOBAL.log_bin, @@GLOBAL.log_bin_trust_function_creators, @@GLOBAL.event_scheduler)" "1,0,ON"
  printf '\nRunning the verbatim self-hosting restore block for %s\n' "$database"
  DB_CONTAINER="$container" DB_NAME="$database" DUMP_FILE="$scratch/$database-20281205T180000Z.sql.gz" \
    CHECK_TABLE=records bash "$scratch/restore-mysql.sh"
  assert_sql "$container" "$database" "SELECT CONCAT_WS(',', @@GLOBAL.log_bin, @@GLOBAL.log_bin_trust_function_creators, @@GLOBAL.event_scheduler)" "1,0,OFF"
  assert_sql "$container" "$database" "SELECT GROUP_CONCAT(TABLE_NAME ORDER BY TABLE_NAME) FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()" "event_audit,records,restored_titles"
  assert_sql "$container" "$database" "SELECT CONCAT_WS(',', DEFAULT_CHARACTER_SET_NAME, DEFAULT_COLLATION_NAME) FROM information_schema.SCHEMATA WHERE SCHEMA_NAME=DATABASE()" "utf8mb4,utf8mb4_0900_ai_ci"
  assert_sql "$container" "$database" "SELECT CONCAT_WS(',', COUNT(*), title, HEX(payload), CHARSET(title), COLLATION(title)) FROM records GROUP BY title, payload" "1,Résumé 🧪,00FF80,utf8mb4,utf8mb4_unicode_ci"
  assert_sql "$container" "$database" "SELECT title FROM restored_titles" "Résumé 🧪"
  assert_sql "$container" "$database" "SELECT fixture_number()" "42"
  assert_sql "$container" "$database" "CALL count_records()" "1"
  assert_sql "$container" "$database" "START TRANSACTION; INSERT INTO records (id, title) VALUES (2, 'trigger check'); SELECT seen FROM records WHERE id=2; ROLLBACK;" "1"
  assert_sql "$container" "$database" "SELECT CONCAT_WS(',', STATUS, DEFINER, LAST_EXECUTED IS NULL) FROM information_schema.EVENTS WHERE EVENT_SCHEMA=DATABASE() AND EVENT_NAME='enabled_event'" "ENABLED,root@%,1"
  assert_sql "$container" "$database" "SELECT COUNT(*) FROM event_audit" "0"
  docker restart --time 1 "$container" >/dev/null
  wait_mysql "$container"
  assert_sql "$container" "$database" "SELECT @@GLOBAL.event_scheduler" "OFF"
  assert_sql "$container" "$database" "SELECT COUNT(*) FROM event_audit" "0"
  printf 'Verified %s tables, row counts, Unicode, binary data, view, routines, trigger, enabled event, and scheduler OFF after restart\n' "$database"
}
assert_restore_refused() {
  local expected=$1
  if DB_CONTAINER="$ghost_restore" DB_NAME=ghost DUMP_FILE="$scratch/ghost-20281205T180000Z.sql.gz" \
    CHECK_TABLE=records bash "$scratch/restore-mysql.sh" > "$scratch/refusal.log" 2>&1; then
    echo "Restore unexpectedly accepted a protected target." >&2
    return 1
  fi
  grep -F "$expected" "$scratch/refusal.log"
  assert_sql "$ghost_restore" ghost "SELECT @@GLOBAL.event_scheduler" "ON"
  assert_sql "$ghost_restore" ghost "SELECT COUNT(*) FROM performance_schema.persisted_variables WHERE VARIABLE_NAME='event_scheduler'" "0"
}
root_mysql "$ghost_restore" --database=ghost <<'SQL'
CREATE PROCEDURE count_records() SELECT 99 AS protected;
CREATE EVENT protected_event ON SCHEDULE EVERY 1 HOUR STARTS CURRENT_TIMESTAMP + INTERVAL 1 HOUR ENABLE DO SELECT 1;
SQL
assert_restore_refused "The target database is not empty."
assert_sql "$ghost_restore" ghost "CALL count_records()" "99"
assert_sql "$ghost_restore" ghost "SELECT STATUS FROM information_schema.EVENTS WHERE EVENT_SCHEMA=DATABASE() AND EVENT_NAME='protected_event'" "ENABLED"
root_mysql "$ghost_restore" --database=ghost -e "DROP PROCEDURE count_records"
assert_restore_refused "The target database is not empty."
root_mysql "$ghost_restore" --database=ghost -e "DROP EVENT protected_event; CREATE PROCEDURE count_records() SELECT 99 AS protected"
assert_restore_refused "The target database is not empty."
assert_sql "$ghost_restore" ghost "CALL count_records()" "99"
root_mysql "$ghost_restore" --database=ghost -e "DROP PROCEDURE count_records; CREATE VIEW protected_view AS SELECT 1"
assert_restore_refused "The target database is not empty."
root_mysql "$ghost_restore" --database=ghost -e "DROP VIEW protected_view; CREATE TABLE protected_table (id INT); CREATE TRIGGER protected_trigger BEFORE INSERT ON protected_table FOR EACH ROW SET NEW.id = 1"
assert_restore_refused "The target database is not empty."
root_mysql "$ghost_restore" --database=ghost -e "DROP TABLE protected_table; CREATE DATABASE unrelated; CREATE EVENT unrelated.protected_event ON SCHEDULE EVERY 1 HOUR STARTS CURRENT_TIMESTAMP + INTERVAL 1 HOUR ENABLE DO SELECT 1"
assert_restore_refused "Use a dedicated MySQL server."
assert_sql "$ghost_restore" ghost "SELECT STATUS FROM information_schema.EVENTS WHERE EVENT_SCHEMA='unrelated' AND EVENT_NAME='protected_event'" "ENABLED"
root_mysql "$ghost_restore" --database=ghost -e "DROP DATABASE unrelated"
echo "The documented guard protected existing routines, events, views, tables and triggers and left shared-server scheduling untouched"

verify_restore "$ghost_restore" ghost
verify_restore "$bridge_restore" "$FIXTURE_BRIDGE_DATABASE"
for container in "$ghost_restore" "$bridge_restore"; do
  DB_CONTAINER="$container" bash "$scratch/resume-events.sh"
done
assert_sql "$ghost_restore" ghost "SELECT @@GLOBAL.event_scheduler" "ON"
assert_sql "$bridge_restore" "$FIXTURE_BRIDGE_DATABASE" "SELECT @@GLOBAL.event_scheduler" "ON"
echo "Both targets restored with the documented grants and commands. The documented resume block enabled scheduling after verification."
