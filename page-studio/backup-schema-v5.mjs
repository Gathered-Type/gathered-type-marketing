// Keep the previous settings and receipts readable by older Studio images.
export const backupSchemaV5 = {
  database: ["UPDATE backup_settings SET retention = 2 WHERE retention = 1"],
  files: [
    "UPDATE content_backup_settings SET retention = 2 WHERE retention = 1",
    `CREATE TABLE IF NOT EXISTS content_backup_pruned (
      id CHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY
    ) ENGINE=InnoDB`,
    `INSERT IGNORE INTO content_backup_pruned (id)
    SELECT o.id FROM content_backup_objects AS o
    JOIN content_backup_runs AS r ON r.id = o.id
    WHERE r.status = 'succeeded' AND o.archive_etag IS NULL AND o.manifest_etag IS NULL`,
  ],
};
