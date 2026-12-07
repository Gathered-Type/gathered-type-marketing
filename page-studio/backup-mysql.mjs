import { createHash } from "node:crypto";
import { BackupError, DEFAULT_SETTINGS, DEFAULT_CONTENT_SETTINGS, MIN_RETENTION } from "./backup-policy.mjs";
import { backupSchemaV1 } from "./backup-schema-v1.mjs";
import { backupSchemaV2 } from "./backup-schema-v2.mjs";
import { backupSchemaV3 } from "./backup-schema-v3.mjs";
import { backupSchemaV4 } from "./backup-schema-v4.mjs";
import { backupSchemaV5 } from "./backup-schema-v5.mjs";

const fields = `id, trigger_kind AS triggerKind, status, started_at AS startedAt, finished_at AS finishedAt,
  bytes, error_code AS error, warning_code AS warning`;
const databaseTables = { settings: "backup_settings", runs: "backup_runs", fields, defaults: DEFAULT_SETTINGS };
const contentTables = {
  settings: "content_backup_settings", runs: "content_backup_runs",
  fields: fields + ", file_count AS fileCount, skipped, sha256", defaults: DEFAULT_CONTENT_SETTINGS,
};
const tables = (kind) => kind === "files" ? contentTables : databaseTables;
const query = (connection, sql, values = []) => connection.query({ sql, values, timeout: 10000 }).then(([rows]) => rows);

async function connect(config, onLoss = () => {}) {
  const { default: mysql } = await import("mysql2");
  const socket = mysql.createConnection({
    ...config, connectTimeout: 5000, enableKeepAlive: true, keepAliveInitialDelay: 10000,
    // The bundled MySQL topology uses Docker DNS and server-generated TLS certificates.
    ssl: { rejectUnauthorized: false },
  });
  socket.on("error", onLoss);
  socket.on("end", onLoss);
  const connection = socket.promise();
  try {
    await connection.connect();
  } catch (error) {
    socket.destroy();
    throw error;
  }
  return { connection, close: () => socket.destroy(), onLoss };
}

const statePrivileges = [
  ["CREATE", "state_grant_create"], ["SELECT", "state_grant_select"],
  ["INSERT", "state_grant_insert"], ["UPDATE", "state_grant_update"],
];

async function checkDirectGrants(connection, { database, user }, required, { includeRoutines = false } = {}) {
  const [{ version, account, partialRevokes }] = await query(connection,
    "SELECT VERSION() AS version, CURRENT_USER() AS account, @@GLOBAL.partial_revokes = 1 AS partialRevokes");
  const separator = account.startsWith(user + "@") ? user.length : account.lastIndexOf("@");
  const userPrefix = "'" + account.slice(0, separator) + "'@'";
  const host = account.slice(separator + 1).toLowerCase();
  const escapedSchema = partialRevokes ? database : database.replaceAll("_", "\\_");
  const rows = await query(connection, `SELECT GRANTEE AS grantee, PRIVILEGE_TYPE AS privilege
    FROM information_schema.SCHEMA_PRIVILEGES
    WHERE CAST(TABLE_SCHEMA AS BINARY) IN (?, ?)
    UNION ALL
    SELECT GRANTEE AS grantee, PRIVILEGE_TYPE AS privilege FROM information_schema.USER_PRIVILEGES
    WHERE ? AND PRIVILEGE_TYPE = 'SHOW_ROUTINE'`, [database, escapedSchema, includeRoutines]);
  // GRANTEE has literal outer delimiters with unescaped user/host text. MySQL
  // matches the account user case-sensitively and the host case-insensitively.
  const privileges = new Set(rows.filter(({ grantee }) =>
    grantee.startsWith(userPrefix) && grantee.endsWith("'") &&
    grantee.slice(userPrefix.length, -1).toLowerCase() === host).map(({ privilege }) => privilege));
  for (const [privilege, error] of required) {
    if (!privileges.has(privilege)) throw new BackupError(error);
  }
  return version;
}

export function createMysqlStore(config) {
  const lockId = "marketing-backups:" + createHash("sha256").update(config.database).digest("hex").slice(0, 40);
  const migrations = new Map();

  async function migrated(connection, kind) {
    if (!migrations.has(kind)) {
      const schema = kind === "files"
        ? [...backupSchemaV2, ...backupSchemaV3, backupSchemaV4.files, ...backupSchemaV5.files]
        : [...backupSchemaV1, backupSchemaV4.database, ...backupSchemaV5.database];
      migrations.set(kind, (async () => {
        for (const sql of schema) await query(connection, sql);
      })().catch((error) => { migrations.delete(kind); throw error; }));
    }
    await migrations.get(kind);
  }

  async function reports(connection, runId, kind, scope) {
    const { settings, runs, fields, defaults } = tables(kind);
    const [saved] = await query(connection, `SELECT frequency, retention FROM ${settings} WHERE id = 1`);
    const [lastSuccess] = await query(connection, `SELECT ${fields} FROM ${runs} WHERE status = 'succeeded' ORDER BY finished_at DESC, id DESC LIMIT 1`);
    const [lastFailure] = await query(connection, `SELECT ${fields} FROM ${runs} WHERE status = 'failed' ORDER BY finished_at DESC, id DESC LIMIT 1`);
    const [lastScheduledFailure] = await query(connection, `SELECT ${fields} FROM ${runs} WHERE trigger_kind = 'scheduled' AND status = 'failed'
      ${kind === "files" ? "AND error_code <> 'interrupted'" : ""} ORDER BY finished_at DESC, id DESC LIMIT 1`);
    const [running] = await query(connection, `SELECT ${fields} FROM ${runs} WHERE status = 'running' ORDER BY id DESC LIMIT 1`);
    const history = await query(connection, `SELECT ${fields} FROM ${runs} ORDER BY id DESC LIMIT 10`);
    const [run] = runId ? await query(connection, `SELECT ${fields} FROM ${runs} WHERE id = ?`, [runId]) : [];
    let retentionHold;
    const unmanagedCandidates = new Map();
    if (scope) {
      const entries = [lastSuccess, lastFailure, run, ...history].filter(Boolean);
      const ids = [...new Set(entries.map(({ id }) => id))];
      if (ids.length) {
        const files = kind === "files";
        const rows = files ? await query(connection, `SELECT r.id, o.manifest_etag IS NOT NULL AND p.id IS NULL AS managed,
          p.id IS NOT NULL AS pruned, o.token, d.problem_path AS problemPath FROM content_backup_runs AS r
          LEFT JOIN content_backup_objects AS o ON o.id = r.id AND o.storage_scope = ?
          LEFT JOIN content_backup_pruned AS p ON p.id = o.id
          LEFT JOIN content_backup_details AS d ON d.id = r.id WHERE r.id IN (?)`, [scope, ids])
          : await query(connection, `SELECT id, NOT pruned AS managed, pruned FROM database_backup_receipts
            WHERE storage_scope = ? AND id IN (?)`, [scope, ids]);
        const byId = new Map(rows.map((row) => [row.id, row]));
        for (const entry of entries) {
          const details = byId.get(entry.id);
          entry.managed = Boolean(details?.managed);
          if (details?.pruned) entry.pruned = true;
          if (!entry.managed && !entry.pruned && entry.status !== "running" &&
              (files ? details?.token : entry.status === "succeeded" || entry.error === "interrupted")) {
            unmanagedCandidates.set(entry.id, details?.token);
          }
          if (entry.error === "content_incomplete" && details?.problemPath) entry.problemPath = details.problemPath;
        }
      }
      if (kind === "files") {
        const [latest] = await query(connection, `SELECT o.id, d.retention_held AS held FROM content_backup_objects AS o
          LEFT JOIN content_backup_details AS d ON d.id = o.id
          LEFT JOIN content_backup_pruned AS p ON p.id = o.id
          WHERE o.storage_scope = ? AND o.manifest_etag IS NOT NULL AND p.id IS NULL ORDER BY o.id DESC LIMIT 1`, [scope]);
        if (latest?.held) retentionHold = latest.id;
      }
    }
    if (saved) saved.retention = Math.max(MIN_RETENTION, saved.retention);
    return { settings: saved ?? defaults, lastSuccess, lastFailure, lastScheduledFailure, running, history, run,
      retentionHold, unmanagedCandidates };
  }

  async function openState(onLoss) {
    // Authenticate before choosing the schema. Otherwise MySQL can deny the
    // handshake without telling Studio which state grants to repair.
    const session = await connect({ ...config, database: undefined }, onLoss);
    try {
      await checkDirectGrants(session.connection, config, statePrivileges);
      await query(session.connection, "USE ??", [config.database]);
      return session;
    } catch (error) {
      session.close();
      throw error;
    }
  }

  async function withState(kind, callback) {
    const { connection, close } = await openState();
    try {
      await migrated(connection, kind);
      return await callback(connection);
    } finally { close(); }
  }

  async function takeLock(connection) {
    const [{ acquired }] = await query(connection, "SELECT GET_LOCK(?, 0) AS acquired", [lockId]);
    if (acquired === null) throw new BackupError("state_unavailable");
    return Boolean(acquired);
  }

  const releaseLock = (connection) => query(connection, "SELECT RELEASE_LOCK(?)", [lockId]);
  // A files worker holds this same lock for its whole run. Once it is gone,
  // waiting for the timeout would only delay the next attempt.
  const reclassify = (connection, now, maxAge, kind) => query(connection, `UPDATE ${tables(kind).runs} SET status = 'failed',
    finished_at = ?, error_code = 'interrupted' WHERE status = 'running'` +
    (kind === "files" ? "" : " AND started_at <= ?"), kind === "files" ? [now] : [now, now - maxAge]);

  function contentObjects(connection, scope) {
    return {
      reserve: ({ id, token, createdAt }) => query(connection,
        "INSERT INTO content_backup_objects (id, storage_scope, token, created_at) VALUES (?, ?, ?, ?)",
        [id, scope, token, createdAt]),
      pending: () => query(connection, `SELECT id, token FROM content_backup_objects
        WHERE storage_scope = ? AND cleanup_pending = TRUE ORDER BY id`, [scope]),
      cleaned: (id) => query(connection,
        "UPDATE content_backup_objects SET cleanup_pending = FALSE WHERE storage_scope = ? AND id = ?", [scope, id]),
      verify: ({ id, archiveEtag, manifestEtag }) => query(connection,
        "UPDATE content_backup_objects SET archive_etag = ?, manifest_etag = ? WHERE storage_scope = ? AND id = ?",
        [archiveEtag, manifestEtag, scope, id]),
      capture: ({ id, fileCount, fileBytes, held }) => query(connection,
        "INSERT INTO content_backup_details (id, file_count, file_bytes, retention_held) VALUES (?, ?, ?, ?)",
        [id, fileCount, fileBytes, held]),
      problem: (id, path) => query(connection,
        "INSERT INTO content_backup_details (id, problem_path) VALUES (?, ?) ON DUPLICATE KEY UPDATE problem_path = ?",
        [id, path, path]),
      confirm: (id) => query(connection,
        "UPDATE content_backup_details SET retention_held = FALSE WHERE id = ?", [id]),
      verified: () => query(connection, `SELECT o.id, o.token, o.archive_etag AS archiveEtag, o.manifest_etag AS manifestEtag,
          COALESCE(d.file_count, r.file_count) AS fileCount, d.file_bytes AS fileBytes,
          COALESCE(d.retention_held, FALSE) AS held
        FROM content_backup_objects AS o
        LEFT JOIN content_backup_details AS d ON d.id = o.id
        LEFT JOIN content_backup_runs AS r ON r.id = o.id
        LEFT JOIN content_backup_pruned AS p ON p.id = o.id
        WHERE o.storage_scope = ? AND o.archive_etag IS NOT NULL AND p.id IS NULL ORDER BY o.id DESC`, [scope]),
      pruned: (id) => query(connection, "INSERT INTO content_backup_pruned (id) VALUES (?)", [id]),
    };
  }

  function databaseObjects(connection, scope) {
    return {
      verify: (id, objects) => query(connection,
        "INSERT INTO database_backup_receipts (id, storage_scope, objects) VALUES (?, ?, ?)",
        [id, scope, JSON.stringify(objects)]),
      verified: () => query(connection,
        "SELECT id, objects FROM database_backup_receipts WHERE storage_scope = ? AND NOT pruned ORDER BY id DESC",
        [scope]),
      pruned: (id) => query(connection,
        "UPDATE database_backup_receipts SET pruned = TRUE WHERE storage_scope = ? AND id = ?", [scope, id]),
    };
  }

  return {
    reports: (runId, now, maxAge, kind, scope) => withState(kind, async (connection) => {
      const data = await reports(connection, runId, kind, scope);
      const stale = data.running && (kind === "files" || data.running.startedAt <= now - maxAge);
      if (!stale || !(await takeLock(connection))) return data;
      try {
        await reclassify(connection, now, maxAge, kind);
        return await reports(connection, runId, kind, scope);
      } finally { await releaseLock(connection); }
    }),
    recordFailedRun: (id, { finishedAt, error, warning }, kind) => withState(kind, (connection) => query(connection,
      `UPDATE ${tables(kind).runs} SET status = 'failed', finished_at = ?, error_code = ?, warning_code = ?
        WHERE id = ? AND status = 'running'`, [finishedAt, error, warning ?? null, id])),
    save: (settings, kind) => withState(kind, (connection) => query(connection,
      `INSERT INTO ${tables(kind).settings} (id, frequency, retention) VALUES (1, ?, ?)
        ON DUPLICATE KEY UPDATE frequency = ?, retention = ?`,
      [settings.frequency, settings.retention, settings.frequency, settings.retention])),
    async acquire(kind) {
      const lost = new AbortController();
      const loseLock = () => lost.abort(new BackupError("lock_lost"));
      const { connection, close } = await openState(loseLock);
      try {
        if (!(await takeLock(connection))) { close(); return null; }
        await migrated(connection, kind);
        const assertHeld = async () => {
          lost.signal.throwIfAborted();
          try {
            const [{ held }] = await query(connection, "SELECT IS_USED_LOCK(?) = CONNECTION_ID() AS held", [lockId]);
            if (held !== 1) loseLock();
          } catch { loseLock(); }
          lost.signal.throwIfAborted();
        };
        let checking = false;
        const heartbeat = setInterval(async () => {
          if (checking || lost.signal.aborted) return;
          checking = true;
          try { await assertHeld(); } catch { loseLock(); }
          finally { checking = false; }
        }, 10000);
        heartbeat.unref();
        return {
          signal: lost.signal,
          contentObjects: (scope) => contentObjects(connection, scope),
          databaseObjects: (scope) => databaseObjects(connection, scope),
          assertHeld,
          reports: (kind) => reports(connection, undefined, kind),
          reclassify: (now, maxAge, kind) => reclassify(connection, now, maxAge, kind),
          begin: (id, triggerKind, startedAt, kind) => query(connection,
            `INSERT INTO ${tables(kind).runs} (id, trigger_kind, status, started_at) VALUES (?, ?, 'running', ?)`,
            [id, triggerKind, startedAt]),
          finish: (id, { status, finishedAt, bytes, error, warning, fileCount, skipped, sha256 }, kind) => {
            const files = kind === "files";
            const archiveFields = files ? ", file_count = ?, skipped = ?, sha256 = ?" : "";
            const archiveValues = files ? [fileCount ?? null, skipped ?? null, sha256 ?? null] : [];
            return query(connection,
              `UPDATE ${tables(kind).runs} SET status = ?, finished_at = ?, bytes = ?, error_code = ?, warning_code = ?
                ${archiveFields} WHERE id = ? AND status = 'running'`,
              [status, finishedAt, bytes ?? null, error ?? null, warning ?? null, ...archiveValues, id]);
          },
          async release() {
            clearInterval(heartbeat);
            try {
              if (!lost.signal.aborted) await releaseLock(connection);
            } finally { close(); }
          },
        };
      } catch (error) {
        close();
        throw error;
      }
    },
  };
}

const requiredSourcePrivileges = [
  ["SELECT", "dump_grant_select"],
  ["SHOW VIEW", "dump_grant_show_view"],
  ["TRIGGER", "dump_grant_trigger"],
  ["EVENT", "dump_grant_event"],
  ["SHOW_ROUTINE", "dump_grant_show_routine"],
];

export async function sourceVersion(config, signal) {
  // Connect without selecting the database so missing schema grants can be diagnosed.
  const { connection, close } = await connect({ ...config, database: undefined });
  try {
    signal.throwIfAborted();
    signal.addEventListener("abort", close, { once: true });
    // Object metadata alone cannot distinguish empty schemas from hidden objects.
    const version = await checkDirectGrants(connection, config, requiredSourcePrivileges, { includeRoutines: true });
    const nonTransactional = await query(connection, `SELECT 1 FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE' AND ENGINE <> 'InnoDB' LIMIT 1`, [config.database]);
    if (nonTransactional.length) throw new BackupError("dump_non_innodb");
    return version;
  } finally {
    signal.removeEventListener("abort", close);
    close();
  }
}


export async function ghostTheme(config) {
  if (!config) return null;
  const { connection, close } = await connect(config);
  try {
    const [theme] = await query(connection, "SELECT id, value FROM settings WHERE `key` = 'active_theme' LIMIT 1");
    return theme ?? null;
  } finally { close(); }
}
