import { createHash, randomUUID } from "node:crypto";
import { HOUR, BackupError, DEFAULT_CONTENT_SETTINGS, DEFAULT_SETTINGS, STORAGE_VARIABLES, backupKey, backupSettings,
  backupStamp, captureShrank, contentKey, compatibleMysql, databaseConfig, nextBackupAt, storageConfig } from "./backup-policy.mjs";
import { createMysqlStore, ghostTheme, sourceVersion } from "./backup-mysql.mjs";
import { contentAvailability, mountedContentIdentity, startContentArchive } from "./backup-content.mjs";
import { dumpVersion, startDump } from "./backup-stream.mjs";

export function createBackupService({
  state, storage, sources, prefix, databasesReady, storageError, now = Date.now,
  timeoutMs = HOUR, clock = globalThis, versionOf = sourceVersion, clientVersion = dumpVersion,
  dump = startDump, warn = console.warn, contentStatus = contentAvailability,
  archive = startContentArchive, contentTimeoutMs = 6 * HOUR, contentScope,
}) {
  const newToken = () => randomUUID().replaceAll("-", "");
  const runTimeout = (kind) => kind === "files" ? contentTimeoutMs : timeoutMs;

  async function kindStatus(kind, runId, time, content) {
    const files = kind === "files";
    let data = { settings: files ? DEFAULT_CONTENT_SETTINGS : DEFAULT_SETTINGS, history: [] };
    let stateError;
    if (state) {
      try { data = await state.reports(runId, time, runTimeout(kind), kind, contentScope); }
      catch (error) { stateError = error instanceof BackupError ? error.code : "state_unavailable"; }
    } else stateError = "database_config";
    const { unmanagedCandidates, ...report } = data;
    if (storage && unmanagedCandidates?.size) {
      const signal = AbortSignal.timeout(3000);
      const present = new Set();
      await Promise.all([...unmanagedCandidates].map(async ([id, token]) => {
        const keys = files ? ["zip", "json"].map((suffix) => contentKey(prefix, id, suffix, token)) :
          sources.map(({ database }) => backupKey(prefix, database, id));
        try { if (await storage.setExists(keys, signal)) present.add(id); }
        catch { /* A missing object or unavailable storage leaves the pair unconfirmed. */ }
      }));
      for (const entry of [report.run, report.lastSuccess, report.lastFailure, ...report.history]) {
        if (entry && present.has(entry.id)) entry.unmanaged = true;
      }
    }
    const configured = files ? Boolean(state && content === "ready") : databasesReady;
    const canRun = Boolean(storage && configured && !stateError);
    return {
      ...report, stateError, canRun, nextAt: canRun ? nextBackupAt(data, time) : null,
      ...(files ? { content } : { databaseError: databasesReady ? null : "database_config" }),
    };
  }

  async function status(runId, kind = "database") {
    const time = now();
    const [database, files] = await Promise.all([
      kindStatus("database", kind === "database" ? runId : undefined, time),
      contentStatus().then((content) => kindStatus("files", kind === "files" ? runId : undefined, time, content)),
    ]);
    return { ...database, files, storageConfigured: Boolean(storage), storageError, storageVariables: STORAGE_VARIABLES };
  }

  async function save(input, kind = "database") {
    const settings = backupSettings(input);
    if (!state) throw new BackupError("database_config");
    try { await state.save(settings, kind); }
    catch (error) {
      if (error instanceof BackupError) throw error;
      throw new BackupError("state_unavailable");
    }
    return status();
  }

  async function uploadDatabases(id, journal, lock, signal) {
    const client = await clientVersion(signal);
    for (const source of sources) {
      let server;
      try { server = await versionOf(source, signal); }
      catch (error) {
        if (error instanceof BackupError) throw error;
        throw new BackupError("dump_connection");
      }
      if (!compatibleMysql(client, server)) throw new BackupError("dump_version");
    }

    let bytes = 0;
    const objects = [];
    const token = newToken();
    for (const source of sources) {
      signal.throwIfAborted();
      const stream = dump(source, signal);
      try {
        const uploaded = await storage.uploadDatabase(
          backupKey(prefix, source.database, id), stream.body, lock.assertHeld, signal, token,
        );
        bytes += uploaded.bytes;
        objects.push(uploaded.object);
      } finally { await stream.close(); }
    }
    await journal.verify(id, objects);
    return { bytes };
  }

  async function checkContent() {
    const status = await contentStatus();
    if (status !== "ready") throw new BackupError("content_" + status);
  }

  async function uploadFiles(id, journal, lock, signal) {
    await checkContent();
    const attempt = { id, token: newToken(), createdAt: now() };
    await journal.reserve(attempt);
    const stream = archive(signal);
    async function* mountedBody() {
      await checkContent();
      yield* stream.body;
      await checkContent();
    }
    try {
      const { archiveEtag, manifestEtag, fileBytes, ...result } = await storage.uploadContent(
        attempt, { body: mountedBody(), report: stream.report }, lock.assertHeld, signal,
      );
      const previous = (await journal.verified()).find((capture) => !capture.held);
      const capture = { id, fileCount: result.fileCount, fileBytes };
      const held = captureShrank(previous, capture);
      await journal.capture({ ...capture, held });
      await journal.verify({ id, archiveEtag, manifestEtag });
      return { result, held };
    } finally { await stream.close(); }
  }

  async function recoverFiles(journal, lock) {
    const pending = await journal.pending();
    const signal = AbortSignal.any([lock.signal, AbortSignal.timeout(10000)]);
    for (const attempt of pending) {
      try {
        await storage.reconcileContent(attempt, lock.assertHeld, signal);
        await journal.cleaned(attempt.id);
      } catch {
        lock.signal.throwIfAborted();
        warn("Page Studio could not reconcile an incomplete files upload. It will retry.");
        if (signal.aborted) break;
      }
    }
  }

  async function sweep(lock, time) {
    const signal = AbortSignal.any([lock.signal, AbortSignal.timeout(10000)]);
    try {
      await storage.sweepUploads(sources.map(({ database }) => database), {
        database: time - timeoutMs - HOUR,
        files: time - contentTimeoutMs - HOUR,
      }, lock.assertHeld, signal);
    } catch {
      lock.signal.throwIfAborted();
      warn("Page Studio could not sweep old multipart uploads. It will retry.");
    }
  }

  async function prune(journal, keep, id, lock, signal) {
    try {
      await storage.retainVerified(await journal.verified(), keep, id, journal.pruned, lock.assertHeld, signal);
    } catch { return "retention_failed"; }
  }

  async function confirmShrink(id) {
    if (!state || !storage) throw new BackupError("state_unavailable");
    const lock = await state.acquire("files");
    if (!lock) throw new BackupError("backup_busy");
    let retentionWarning;
    try {
      const journal = lock.contentObjects(contentScope);
      const [latest] = await journal.verified();
      const signal = AbortSignal.any([lock.signal, AbortSignal.timeout(30000)]);
      if (latest?.id !== id || !latest.held || !await storage.matches(latest, signal)) {
        throw new BackupError("content_confirmation_stale");
      }
      const { settings } = await lock.reports("files");
      await lock.assertHeld();
      await journal.confirm(id);
      retentionWarning = await prune(journal, settings.retention, id, lock, signal);
    } finally { await lock.release(); }
    return { ...await status(), retentionWarning };
  }

  async function execute(lock, id, settings, kind) {
    const timeout = new AbortController();
    const timer = clock.setTimeout(() => timeout.abort(new BackupError("timeout")), runTimeout(kind));
    const signal = AbortSignal.any([lock.signal, timeout.signal]);
    const files = kind === "files";
    let result;
    let journal;
    try {
      journal = files ? lock.contentObjects(contentScope) : lock.databaseObjects(contentScope);
      const capture = files ? await uploadFiles(id, journal, lock, signal) :
        { result: await uploadDatabases(id, journal, lock, signal), held: false };
      signal.throwIfAborted();
      const finishedAt = now();
      const warning = capture.held ? "retention_held" : await prune(journal, settings.retention, id, lock, signal);
      lock.signal.throwIfAborted();
      result = { status: "succeeded", finishedAt, ...capture.result, warning };
    } catch (cause) {
      const error = signal.reason ?? cause;
      result = {
        status: "failed", finishedAt: now(), error: error instanceof BackupError ? error.code : "backup_failed",
        warning: cause instanceof BackupError ? cause.warning : undefined,
      };
      if (files && journal && error?.problemPath) {
        try { await journal.problem(id, error.problemPath); }
        catch { warn("Page Studio could not record an unreadable files path."); }
      }
    } finally { clock.clearTimeout(timer); }

    try {
      if (result.status === "succeeded") lock.signal.throwIfAborted();
      await lock.finish(id, result, kind);
    } catch {
      if (result.status === "succeeded") {
        result = { status: "failed", finishedAt: now(), error: lock.signal.aborted ? "lock_lost" : "state_unavailable" };
      }
      try {
        // KILL closes the lock session. A fresh connection can finalize this
        // run only while its own row is still running.
        await state.recordFailedRun(id, result, kind);
      } catch {
        // If MySQL is unreachable, the next lock holder handles the stale row.
        warn("Page Studio backup status could not be written.");
      }
    } finally {
      try { await lock.release(); } catch { warn("Page Studio backup lock could not be released."); }
    }
    return result;
  }

  async function start(triggerKind, kind = "database") {
    const files = kind === "files";
    let unavailable = storageError;
    if (!unavailable && !storage) unavailable = "storage_unconfigured";
    if (!unavailable && (!state || (!files && !databasesReady))) unavailable = "database_config";
    if (unavailable) {
      if (triggerKind === "scheduled") return { outcome: "disabled" };
      throw new BackupError(unavailable);
    }
    let lock;
    try {
      lock = await state.acquire(kind);
      if (!lock) return { outcome: "already_running" };
      const time = now();
      // The shared lock means neither kind can be uploading. Sweep before
      // starting either kind, including a due database run on startup.
      await sweep(lock, time);
      await lock.reclassify(time, runTimeout(kind), kind);
      if (files) {
        await recoverFiles(lock.contentObjects(contentScope), lock);
        const availability = await contentStatus();
        if (availability !== "ready") {
          if (triggerKind === "scheduled") return { outcome: "disabled" };
          throw new BackupError("content_" + availability);
        }
      }
      const data = await lock.reports(kind);
      if (data.running) return { outcome: "already_running", id: data.running.id };
      const nextAt = nextBackupAt(data, time);
      if (triggerKind === "scheduled" && (nextAt === null || nextAt > time)) return { outcome: "not_due" };

      // Timestamp keys are shared by all sources. Advance past the last allocated
      // second if two requests land together or the wall clock moves backwards.
      const previous = data.history[0]?.id;
      let id = backupStamp(time);
      if (previous >= id) {
        const stamp = previous.replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/, "$1-$2-$3T$4:$5:$6Z");
        id = backupStamp(Date.parse(stamp) + 1000);
      }
      await lock.begin(id, triggerKind, time, kind);
      const completion = execute(lock, id, data.settings, kind);
      lock = null; // execute owns release once the run starts.
      return { outcome: "started", id, completion };
    } catch (error) {
      if (error instanceof BackupError) throw error;
      throw new BackupError("state_unavailable");
    } finally {
      if (lock) {
        try { await lock.release(); } catch { warn("Page Studio backup lock could not be released."); }
      }
    }
  }

  let checking = false;
  async function tick() {
    if (checking) return;
    checking = true;
    try {
      for (const kind of ["database", "files"]) {
        try {
          const run = await start("scheduled", kind);
          await run.completion;
        } catch { warn("Page Studio could not check the " + kind + " backup schedule."); }
      }
    } finally { checking = false; }
  }

  function schedule() {
    if (!storage || !state) return () => {};
    const interval = clock.setInterval(() => { void tick(); }, HOUR);
    interval.unref?.();
    void tick();
    return () => clock.clearInterval(interval);
  }

  return { status, save, start, schedule, tick, confirmShrink };
}

export function backupsFromEnvironment(env = process.env) {
  let config;
  let storageError;
  try { config = storageConfig(env); }
  catch (error) { storageError = error.code; }
  const { state, sources, ready } = databaseConfig(env);
  let client;
  const storage = () => client ??= import("./backup-storage.mjs").then(({ createBackupStorage }) => createBackupStorage(config));
  return createBackupService({
    state: state && createMysqlStore(state),
    storage: config && {
      async uploadDatabase(...args) { return (await storage()).uploadDatabase(...args); },
      async uploadContent(...args) { return (await storage()).uploadContent(...args); },
      async retainVerified(...args) { return (await storage()).retainVerified(...args); },
      async matches(...args) { return (await storage()).matches(...args); },
      async setExists(...args) { return (await storage()).setExists(...args); },
      async sweepUploads(...args) { return (await storage()).sweepUploads(...args); },
      async reconcileContent(...args) { return (await storage()).reconcileContent(...args); },
    },
    sources, prefix: config?.prefix, databasesReady: ready, storageError,
    async contentStatus() {
      const available = await contentAvailability();
      if (available !== "ready") return available;
      try { return await mountedContentIdentity(await ghostTheme(state && sources[0])) ? "ready" : "identity"; }
      catch { return "identity"; }
    },
    contentScope: config && createHash("sha256").update(JSON.stringify([config.endpoint, config.bucket, config.prefix])).digest("hex"),
  });
}
