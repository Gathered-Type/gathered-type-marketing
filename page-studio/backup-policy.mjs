export const HOUR = 3600000;
export const MIN_RETENTION = 2;
export const DEFAULT_SETTINGS = Object.freeze({ frequency: "monthly", retention: 12 });
export const DEFAULT_CONTENT_SETTINGS = Object.freeze({ frequency: "off", retention: 3 });
export const STORAGE_VARIABLES = [
  "BACKUP_S3_ENDPOINT", "BACKUP_S3_BUCKET", "BACKUP_S3_ACCESS_KEY_ID", "BACKUP_S3_SECRET_ACCESS_KEY",
];

export class BackupError extends Error {
  constructor(code, warning, problemPath) {
    super(code);
    this.code = code;
    this.warning = warning;
    this.problemPath = problemPath;
  }
}

export function backupSettings(value) {
  if (!["off", "daily", "weekly", "monthly"].includes(value?.frequency) ||
      !Number.isInteger(value.retention) || value.retention < MIN_RETENTION || value.retention > 365)
    throw new BackupError("invalid_settings");
  return { frequency: value.frequency, retention: value.retention };
}

export function nextBackupAt({ settings, lastSuccess, lastScheduledFailure }, now) {
  if (settings.frequency === "off") return null;
  let due = lastSuccess?.finishedAt ?? now;
  if (lastSuccess) {
    if (settings.frequency === "monthly") {
      const date = new Date(due);
      const day = date.getUTCDate();
      date.setUTCDate(1);
      date.setUTCMonth(date.getUTCMonth() + 1);
      const monthEnd = new Date(date);
      monthEnd.setUTCMonth(monthEnd.getUTCMonth() + 1, 0);
      date.setUTCDate(Math.min(day, monthEnd.getUTCDate()));
      due = date.getTime();
    } else {
      due += (settings.frequency === "weekly" ? 168 : 24) * HOUR;
    }
  }
  if (lastScheduledFailure && lastScheduledFailure.finishedAt >= (lastSuccess?.finishedAt ?? 0))
    due = Math.max(due, lastScheduledFailure.finishedAt + 6 * HOUR);
  return due;
}

export function storageConfig(env) {
  if (!STORAGE_VARIABLES.every((name) => env[name]?.trim())) return null;
  const { BACKUP_S3_ENDPOINT: endpoint, BACKUP_S3_BUCKET: bucket,
    BACKUP_S3_ACCESS_KEY_ID: accessKeyId, BACKUP_S3_SECRET_ACCESS_KEY: secretAccessKey } = env;
  const prefix = (env.BACKUP_S3_PREFIX || "gathered-type-marketing").replace(/^\/+|\/+$/g, "");
  let url;
  try { url = new URL(endpoint); } catch { throw new BackupError("storage_config"); }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password ||
      url.search || url.hash || url.pathname !== "/" ||
      !/^[a-z0-9][a-z0-9.-]+[a-z0-9]$/.test(bucket) ||
      !/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(prefix)) {
    throw new BackupError("storage_config");
  }
  return { endpoint: url.origin, bucket, prefix, region: env.BACKUP_S3_REGION || "auto", accessKeyId, secretAccessKey };
}

const schemaName = /^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,63}$/;
export function databaseConfig(env) {
  const source = (group) => {
    const prefix = "BACKUP_MYSQL_" + group + "_";
    const host = env[prefix + "HOST"];
    const port = Number(env[prefix + "PORT"] || 3306);
    const database = env[prefix + "DATABASE"];
    const user = env[prefix + "USER"];
    const password = env[prefix + "PASSWORD"];
    if (!host || !schemaName.test(database ?? "") || !user || !password ||
        !Number.isInteger(port) || port < 1 || port > 65535) return null;
    return { host, port, database, user, password };
  };
  const ghost = source("GHOST");
  const bridge = source("BRIDGE");
  const bridgeExpected = Object.entries(env).some(([name, value]) =>
    name.startsWith("BACKUP_MYSQL_BRIDGE_") && Boolean(value));
  const stateDatabase = env.BACKUP_MYSQL_STATE_DATABASE || "marketing_backups";
  const sources = [ghost, bridge].filter(Boolean);
  const state = ghost && schemaName.test(stateDatabase) &&
    !["mysql", "information_schema", "performance_schema", "sys", ghost.database].some(
      (name) => name.toLowerCase() === stateDatabase.toLowerCase()
    ) ? { ...ghost, database: stateDatabase } : null;
  const ready = Boolean(state && (!bridgeExpected || bridge) &&
    (!bridge || bridge.database.toLowerCase() !== ghost.database.toLowerCase()) &&
    (!bridge || bridge.database.toLowerCase() !== stateDatabase.toLowerCase()));
  return { state, sources, ready };
}

export const backupStamp = (time) => new Date(time).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
export const backupKey = (prefix, database, stamp) => `${prefix}/${database}-${stamp}.sql.gz`;

export const contentPrefix = (prefix) => prefix + "/ghost-content";
export const contentKey = (prefix, stamp, suffix = "zip", token) =>
  `${contentPrefix(prefix)}${token ? "/" + token : ""}/content-${stamp}.${suffix}`;

export function backupUploadKind(key, prefix, databases) {
  if (!key.startsWith(prefix + "/")) return null;
  const name = key.slice(prefix.length + 1);
  if (/^ghost-content\/(?:[0-9a-f]{32}\/)?content-\d{8}T\d{6}Z\.zip$/.test(name)) return "files";
  const stamp = name.match(/-(\d{8}T\d{6}Z)\.sql\.gz$/)?.[1];
  return stamp && databases.some((database) => backupKey(prefix, database, stamp) === key) ? "database" : null;
}

export function captureShrank(previous, capture) {
  // Compare stable regular file bytes, excluding headers and provisional data.
  return Boolean(previous && (
    (previous.fileCount != null && capture.fileCount * 2 < previous.fileCount) ||
    (previous.fileBytes != null && capture.fileBytes * 2 < previous.fileBytes)
  ));
}

export function mysqlSeries(version) {
  if (typeof version !== "string" || /mariadb|percona/i.test(version)) return null;
  const match = version.match(/^(\d+)\.(\d+)\.\d+(?:\b|$)/);
  return match ? [Number(match[1]), Number(match[2])] : null;
}

export function compatibleMysql(client, server) {
  const from = mysqlSeries(client);
  const to = mysqlSeries(server);
  return Boolean(from && to && (from[0] > to[0] || (from[0] === to[0] && from[1] >= to[1])));
}
