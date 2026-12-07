// Files continue to use the v3 object journal. These tables add capture
// details and database set receipts without changing the old run tables.
export const backupSchemaV4 = {
  files: `CREATE TABLE IF NOT EXISTS content_backup_details (
    id CHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
    file_count INT UNSIGNED,
    file_bytes BIGINT UNSIGNED,
    retention_held BOOLEAN NOT NULL DEFAULT FALSE,
    problem_path TEXT
  ) ENGINE=InnoDB`,
  database: `CREATE TABLE IF NOT EXISTS database_backup_receipts (
    id CHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
    storage_scope CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    objects JSON NOT NULL,
    pruned BOOLEAN NOT NULL DEFAULT FALSE,
    INDEX database_backup_receipts_scope (storage_scope, pruned, id)
  ) ENGINE=InnoDB`,
};
