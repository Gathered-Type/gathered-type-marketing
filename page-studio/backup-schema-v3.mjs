// The journal records a unique upload destination before contacting storage.
// Verified receipts also authorize retention, independently of object names.
export const backupSchemaV3 = [
  `CREATE TABLE IF NOT EXISTS content_backup_objects (
    id CHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
    storage_scope CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    token CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    created_at BIGINT UNSIGNED NOT NULL,
    cleanup_pending BOOLEAN NOT NULL DEFAULT TRUE,
    archive_etag VARCHAR(255),
    manifest_etag VARCHAR(255),
    INDEX content_backup_objects_cleanup (storage_scope, cleanup_pending, id)
  ) ENGINE=InnoDB`,
];
