// Independent tables preserve the original database backup format and allow
// the previous Studio image to use the same state schema and advisory lock.
export const backupSchemaV2 = [
  `CREATE TABLE IF NOT EXISTS content_backup_settings (
    id TINYINT UNSIGNED NOT NULL PRIMARY KEY,
    frequency ENUM('off','daily','weekly','monthly') NOT NULL,
    retention SMALLINT UNSIGNED NOT NULL,
    CHECK (id = 1),
    CHECK (retention BETWEEN 1 AND 365)
  ) ENGINE=InnoDB`,
  `CREATE TABLE IF NOT EXISTS content_backup_runs (
    id CHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
    trigger_kind ENUM('manual','scheduled') NOT NULL,
    status ENUM('running','succeeded','failed') NOT NULL,
    started_at BIGINT UNSIGNED NOT NULL,
    finished_at BIGINT UNSIGNED,
    bytes BIGINT UNSIGNED,
    error_code VARCHAR(40),
    warning_code VARCHAR(40),
    file_count INT UNSIGNED,
    skipped INT UNSIGNED,
    sha256 CHAR(64) CHARACTER SET ascii,
    INDEX content_backup_runs_status (status, finished_at),
    INDEX content_backup_runs_trigger_status (trigger_kind, status, finished_at)
  ) ENGINE=InnoDB`,
];
