import assert from "node:assert/strict";
import { once } from "node:events";
import { Readable } from "node:stream";
import { access, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { HOUR, BackupError, DEFAULT_SETTINGS, backupKey, backupSettings, backupStamp, compatibleMysql,
  backupUploadKind, captureShrank, contentKey, databaseConfig, nextBackupAt, storageConfig } from "../backup-policy.mjs";
import { createBackupService } from "../backups.mjs";
import { createStudioServer } from "../server.mjs";
import { contentIdentity, startContentArchive } from "../backup-content.mjs";
import { createBackupStorage } from "../backup-storage.mjs";

const t0 = Date.parse("2028-01-31T11:12:13Z");

test("backup schedules use UTC calendar months and scheduled failures back off", () => {
  const lastSuccess = { finishedAt: t0 };
  const monthly = { settings: DEFAULT_SETTINGS, lastSuccess };
  assert.equal(nextBackupAt(monthly, t0), Date.parse("2028-02-29T11:12:13Z"));
  assert.equal(nextBackupAt({ ...monthly, lastSuccess: { finishedAt: Date.parse("2027-01-31T11:12:13Z") } }, t0),
    Date.parse("2027-02-28T11:12:13Z"));
  assert.equal(nextBackupAt({ settings: { frequency: "weekly" }, lastSuccess }, t0), t0 + 168 * HOUR);
  assert.equal(nextBackupAt({ settings: { frequency: "daily" }, lastSuccess }, t0), t0 + 24 * HOUR);
  assert.equal(nextBackupAt({ settings: { frequency: "off" }, lastSuccess }, t0), null);
  assert.equal(nextBackupAt({ settings: DEFAULT_SETTINGS }, t0), t0);
  assert.equal(nextBackupAt({ settings: DEFAULT_SETTINGS, lastScheduledFailure: { finishedAt: t0 - HOUR } }, t0), t0 + 5 * HOUR);
  assert.deepEqual(backupSettings(DEFAULT_SETTINGS), DEFAULT_SETTINGS);
  for (const retention of [0, 1, 366, 2.5, "12"]) {
    assert.throws(() => backupSettings({ frequency: "monthly", retention }), { code: "invalid_settings" });
  }
});

test("configuration ignores media credentials and requires every configured source", () => {
  const env = {
    BACKUP_S3_ENDPOINT: "https://storage.example", BACKUP_S3_BUCKET: "archive-example",
    BACKUP_S3_ACCESS_KEY_ID: "fixture-key", BACKUP_S3_SECRET_ACCESS_KEY: "fixture-secret",
  };
  assert.equal(storageConfig({ MEDIA_S3_BUCKET: "public-media" }), null);
  assert.equal(storageConfig({ ...env, BACKUP_S3_BUCKET: "" }), null);
  assert.equal(storageConfig(env).region, "auto");
  assert.equal(storageConfig({ ...env, BACKUP_S3_PREFIX: "/workspace/nightly/" }).prefix, "workspace/nightly");
  assert.throws(() => storageConfig({ ...env, BACKUP_S3_ENDPOINT: "https://user:pass@storage.example" }), { code: "storage_config" });
  const ghost = {
    BACKUP_MYSQL_GHOST_HOST: "ghost-fixture", BACKUP_MYSQL_GHOST_DATABASE: "story_database",
    BACKUP_MYSQL_GHOST_USER: "fixture", BACKUP_MYSQL_GHOST_PASSWORD: "fixture-pass",
  };
  assert.equal(databaseConfig(ghost).ready, true);
  assert.equal(databaseConfig({ ...ghost, BACKUP_MYSQL_BRIDGE_HOST: "second-fixture" }).ready, false);
  assert.equal(databaseConfig({ ...ghost, BACKUP_MYSQL_STATE_DATABASE: "story_database" }).ready, false);
});

test("MySQL compatibility compares release series and rejects non-MySQL versions", () => {
  assert.equal(compatibleMysql("8.0.40", "8.0.46"), true);
  assert.equal(compatibleMysql("8.0.46", "8.4.1"), false);
  assert.equal(compatibleMysql("8.4.0", "8.0.46"), true);
  assert.equal(compatibleMysql("9.0.0", "8.4.1"), true);
  assert.equal(compatibleMysql("8.4.1", "10.5.3-MariaDB"), false);
});

test("multipart sweep recognizes exact service keys", () => {
  const prefix = "example/nightly";
  const databases = ["story_database", "dispatch-database"];
  const stamp = backupStamp(t0);
  assert.equal(backupUploadKind(backupKey(prefix, databases[0], stamp), prefix, databases), "database");
  assert.equal(backupUploadKind(contentKey(prefix, stamp, "zip", "a".repeat(32)), prefix, databases), "files");
  assert.equal(backupUploadKind(contentKey(prefix, stamp), prefix, databases), "files");
  for (const key of [backupKey(prefix, "other", stamp), backupKey(prefix + "/child", databases[0], stamp),
    backupKey(prefix, databases[0], stamp) + ".copy", contentKey(prefix, stamp, "json")]) {
    assert.equal(backupUploadKind(key, prefix, databases), null, key);
  }
});

test("volume identity binds even identical theme layouts to the right Ghost database", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "backup-identity-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const theme = { id: "1234567890abcdef12345678", value: "fixture-theme" };
  assert.equal(await contentIdentity(root, theme), false, "an empty mounted volume is not identified");
  await mkdir(join(root, "themes", theme.value), { recursive: true });
  await mkdir(join(root, "settings"));
  await writeFile(join(root, "themes", theme.value, "package.json"), "{}");
  await writeFile(join(root, ".studio-content-id"), "abcdabcdabcdabcdabcdabcd\n");
  assert.equal(await contentIdentity(root, theme), false, "another Ghost instance can have the same theme");
  await writeFile(join(root, ".studio-content-id"), theme.id + "\n");
  assert.equal(await contentIdentity(root, theme), true, "a bound site needs no uploads");
  const bundled = { ...theme, value: "source" };
  await symlink("/var/lib/ghost/current/content/themes/source", join(root, "themes", "source"));
  await symlink("/tmp/source", join(root, "themes", "casper"));
  assert.equal(await contentIdentity(root, bundled), true);
  assert.equal(await contentIdentity(root, { ...theme, value: "casper" }), false);
  assert.equal(await contentIdentity(root, { ...theme, value: "another-theme" }), false);
  assert.equal(await contentIdentity(root, { ...theme, value: "../" + theme.value }), false);
});

test("capture shrink detects lost file counts and bytes separately", () => {
  const previous = { fileCount: 10, fileBytes: 1024 };
  assert.equal(captureShrank(previous, { fileCount: 4, fileBytes: 1024 }), true);
  assert.equal(captureShrank(previous, { fileCount: 10, fileBytes: 511 }), true);
  assert.equal(captureShrank(previous, { fileCount: 5, fileBytes: 512 }), false);
  assert.equal(captureShrank(null, { fileCount: 1, fileBytes: 10 }), false);
});

function fixture({ scenario = "success", configured = true, timeoutMs = 1000, history = [] } = {}) {
  const events = [];
  let result;
  const held = new AbortController();
  const report = { settings: DEFAULT_SETTINGS, history };
  const service = createBackupService({
    now: () => t0, timeoutMs, prefix: "scheduled", databasesReady: true,
    sources: [{ database: "story_database" }], warn: (line) => events.push(line),
    state: {
      reports: async () => report,
      acquire: async () => {
        events.push("acquire");
        if (scenario === "already") return null;
        return {
          signal: held.signal, databaseObjects: emptyJournal, assertHeld: async () => held.signal.throwIfAborted(),
          reports: async () => report, reclassify: async () => events.push("reclassify"),
          begin: async (id) => events.push(id),
          finish: async (_id, value) => { result = value; events.push("record"); },
          release: async () => events.push("release"),
        };
      },
    },
    clientVersion: async () => "8.0.46",
    versionOf: async () => "8.0.45",
    dump(_source, signal) {
      async function* body() {
        yield Buffer.from("compressed-a");
        if (scenario === "exit") throw new BackupError("dump_failed");
        if (scenario === "lock") held.abort(new BackupError("lock_lost"));
        if (scenario === "timeout") await once(signal, "abort");
        signal.throwIfAborted();
        yield Buffer.from("compressed-b");
      }
      return {
        body: body(),
        async close() { events.push("dump closed"); },
      };
    },
    storage: configured ? {
      async sweepUploads() { events.push("sweep"); },
      async uploadDatabase(key, body, assertHeld) {
        events.push("upload " + key);
        try {
          for await (const _chunk of body) {
            events.push("part");
            if (scenario === "upload") throw new BackupError("storage_upload");
          }
          await assertHeld();
          events.push("complete");
          if (scenario === "head") throw new BackupError("storage_verify");
          return { bytes: 24, object: {} };
        } catch (error) {
          events.push("abort upload");
          throw error;
        }
      },
      async retainVerified() {
        events.push("retention");
        if (scenario === "retention") throw new Error("fixture storage error");
      },
    } : null,
  });
  return { service, events, result: () => result };
}

test("inert without storage", async () => {
  const { service, events } = fixture({ configured: false });
  assert.deepEqual(await service.start("scheduled"), { outcome: "disabled" });
  await assert.rejects(service.start("manual"), { code: "storage_unconfigured" });
  assert.equal((await service.status()).canRun, false);
  assert.deepEqual(events, []);
});

for (const [scenario, error] of Object.entries({
  success: undefined, exit: "dump_failed", upload: "storage_upload", head: "storage_verify",
  timeout: "timeout", lock: "lock_lost", retention: undefined,
})) {
  test(`backup orchestration: ${scenario}`, async () => {
    const { service, events, result } = fixture({ scenario, timeoutMs: scenario === "timeout" ? 10 : 1000 });
    const started = await service.start("manual");
    assert.equal(started.outcome, "started");
    assert.deepEqual(await started.completion, result());
    assert.equal(result().error, error);
    if (["exit", "upload", "timeout", "lock"].includes(scenario)) assert.ok(!events.includes("complete"));
    if (error) assert.ok(!events.includes("retention"));
    assert.ok(events.includes("dump closed"));
    assert.deepEqual(events.slice(-2), ["record", "release"]);
    if (!error) {
      assert.ok(events.indexOf("sweep") < events.findIndex((event) => event.startsWith("upload ")));
      assert.equal(result().bytes, 24);
      assert.equal(result().warning, scenario === "retention" ? "retention_failed" : undefined);
    }
  });
}

test("lock contention reports already running and does not start a dump", async () => {
  const { service, events } = fixture({ scenario: "already" });
  assert.deepEqual(await service.start("manual"), { outcome: "already_running" });
  assert.deepEqual(events, ["acquire"]);
});

for (const scenario of ["interrupted", "upload rejected", "complete uncertain", "empty HEAD", "unavailable HEAD"]) {
  test(`multipart safety: ${scenario}`, async () => {
    const calls = [];
    const client = {
      async send(command) {
        const name = command.constructor.name;
        calls.push(name);
        if (name === "CreateMultipartUploadCommand") return { UploadId: "test-upload" };
        if (name === "UploadPartCommand") {
          if (scenario === "upload rejected") throw new Error("fixture upload rejected");
          return { ETag: "fixture-tag" };
        }
        if (name === "CompleteMultipartUploadCommand") {
          assert.equal(command.input.IfNoneMatch, "*");
          if (scenario === "complete uncertain") throw new Error("fixture response lost");
        }
        if (name === "ListPartsCommand") throw Object.assign(new Error("no multipart upload"), {
          $metadata: { httpStatusCode: 404 },
        });
        if (name === "HeadObjectCommand") {
          if (scenario === "unavailable HEAD") throw new Error("fixture temporarily unavailable");
          return { ContentLength: 0 };
        }
        return {};
      },
    };
    const storage = createBackupStorage({ bucket: "fixture-bucket" }, client);
    async function* dumpBytes() {
      yield Buffer.alloc(8 * 1024 * 1024);
      if (scenario === "interrupted") throw new BackupError("dump_failed");
    }
    const expected = {
      interrupted: "dump_failed", "upload rejected": "storage_upload", "complete uncertain": "storage_upload",
      "empty HEAD": "storage_verify", "unavailable HEAD": "storage_verify",
    };
    await assert.rejects(storage.upload("fixture/test.sql.gz", dumpBytes(), async () => {}, new AbortController().signal),
      { code: expected[scenario] });
    assert.deepEqual(calls.slice(0, 2), ["CreateMultipartUploadCommand", "UploadPartCommand"]);
    if (["interrupted", "upload rejected"].includes(scenario)) {
      assert.deepEqual(calls.slice(2), ["AbortMultipartUploadCommand", "ListPartsCommand"]);
    } else if (scenario === "complete uncertain") {
      assert.deepEqual(calls.slice(2), ["CompleteMultipartUploadCommand", "AbortMultipartUploadCommand", "ListPartsCommand"]);
    } else {
      assert.deepEqual(calls.slice(2), ["CompleteMultipartUploadCommand", "HeadObjectCommand"]);
    }
  });
}

test("the small archive writer waits for multipart creation before emitting bytes", async (context) => {
  const fixture = await mkdtemp(join(tmpdir(), "files-writer-"));
  await writeFile(join(fixture, "python3"), `#!/bin/sh
touch "$(dirname "$0")/started"
printf archive
printf '{"fileCount":1,"skipped":{},"examples":[]}' >&2
`, { mode: 0o700 });
  const path = process.env.PATH;
  process.env.PATH = fixture + ":" + path;
  const signal = new AbortController().signal;
  const stream = startContentArchive(signal);
  context.after(async () => {
    process.env.PATH = path;
    await stream.close();
    await rm(fixture, { recursive: true });
  });
  await delay(250); // Simulate the multipart creation request still outstanding.
  await assert.rejects(access(join(fixture, "started")), { code: "ENOENT" });
  const chunks = [];
  for await (const chunk of stream.body) chunks.push(chunk);
  assert.equal(Buffer.concat(chunks).toString(), "archive");
  assert.equal(stream.report().fileCount, 1);
});

const emptyJournal = () => ({
  pending: async () => [], verified: async () => [],
  reserve: async () => {}, verify: async () => {}, pruned: async () => {}, capture: async () => {},
});

test("files retention keeps the current verified pair and rejects replaced objects even with the right names", async () => {
  const prefix = "example/nightly";
  const current = { id: backupStamp(t0), token: "live", archiveEtag: "live-zip", manifestEtag: "live-json" };
  const replaced = { id: backupStamp(t0 - HOUR), token: "replaced", archiveEtag: "old-zip", manifestEtag: "old-json" };
  const older = { id: backupStamp(t0 - 2 * HOUR), token: "older", archiveEtag: "older-zip", manifestEtag: "older-json" };
  const oldest = { id: backupStamp(t0 - 3 * HOUR), token: "oldest", archiveEtag: "oldest-zip", manifestEtag: "oldest-json" };
  const receipts = [current, replaced, older, oldest];
  const objectKey = ({ id, token }, suffix) => contentKey(prefix, id, suffix, token);
  const objects = new Map(receipts.flatMap((receipt) => [
    [objectKey(receipt, "zip"), { ETag: receipt.archiveEtag, Metadata: { "backup-token": receipt.token } }],
    [objectKey(receipt, "json"), { ETag: receipt.manifestEtag, Metadata: { "backup-token": receipt.token } }],
  ]));
  objects.set(objectKey(replaced, "zip"), { ETag: replaced.archiveEtag, Metadata: {} });
  const deleted = [];
  const storage = createBackupStorage({ prefix }, {
    async send({ constructor, input }) {
      if (constructor.name === "HeadObjectCommand") return objects.get(input.Key);
      assert.equal(constructor.name, "DeleteObjectCommand");
      assert.equal(input.IfMatch, undefined);
      deleted.push(input.Key);
    },
  });
  const signal = new AbortController().signal;
  for (const keep of [0, 1, undefined]) {
    deleted.length = 0;
    await storage.retainVerified(receipts, keep, current.id, async () => {}, async () => {}, signal);
    assert.deepEqual(deleted, [objectKey(oldest, "json"), objectKey(oldest, "zip")]);
  }
  await assert.rejects(storage.retainVerified(receipts.slice(1), 0, current.id, async () => {}, async () => {}, signal),
    { code: "retention_failed" });
});

test("retention stops when a fresh check loses the kept pair and otherwise deletes oldest first", async () => {
  const prefix = "example/nightly";
  const token = "receipt-token";
  const receipts = [0, 1, 2, 3].map((age) => ({
    id: backupStamp(t0 - HOUR * age), token, archiveEtag: "zip", manifestEtag: "json",
  }));
  let keepChecks = 0;
  let interrupt = true;
  const deleted = [];
  const storage = createBackupStorage({ prefix }, {
    async send({ constructor, input }) {
      const previous = input.Key.includes(receipts[1].id);
      if (constructor.name === "HeadObjectCommand") {
        if (previous && interrupt && ++keepChecks > 2) {
          throw Object.assign(new Error("gone"), { $metadata: { httpStatusCode: 404 } });
        }
        return { ETag: input.Key.endsWith(".zip") ? "zip" : "json", Metadata: { "backup-token": token } };
      }
      assert.equal(constructor.name, "DeleteObjectCommand");
      deleted.push(input.Key);
    },
  });
  const controller = new AbortController();
  const run = () => storage.retainVerified(receipts, 1, receipts[0].id, async () => {}, async () => {}, controller.signal);
  await assert.rejects(run(), { code: "retention_failed" });
  assert.deepEqual(deleted, []);
  interrupt = false;
  await run();
  assert.deepEqual(deleted, receipts.slice(2).reverse().flatMap(({ id }) =>
    ["json", "zip"].map((suffix) => contentKey(prefix, id, suffix, token))));
});

test("missing read-only content mount leaves a configured database backup runnable", async () => {
  const service = createBackupService({
    state: {
      reports: async () => ({ settings: DEFAULT_SETTINGS, history: [] }),
      acquire: async () => ({
        contentObjects: emptyJournal, reclassify: async () => {}, release: async () => {},
        signal: new AbortController().signal,
      }),
    },
    storage: { async sweepUploads() {} }, sources: [], databasesReady: true, contentStatus: async () => "unconfigured",
  });
  const data = await service.status();
  assert.equal(data.canRun, true);
  assert.equal(data.files.canRun, false);
  assert.equal(data.files.content, "unconfigured");
  assert.equal((await service.start("scheduled", "files")).outcome, "disabled");
  await assert.rejects(service.start("manual", "files"), { code: "content_unconfigured" });
});

for (const failure of ["database", "files"]) {
  test(`scheduled kinds complete separately when ${failure} fails`, async () => {
    const events = [];
    const service = createBackupService({
      now: () => t0, contentStatus: async () => "ready", prefix: "fixture",
      databasesReady: true, sources: [{ database: "stories" }],
      state: {
        async acquire(kind) {
          events.push(["acquire", kind]);
          const signal = new AbortController().signal;
          return {
            signal, contentObjects: emptyJournal, databaseObjects: emptyJournal, assertHeld: async () => {}, reclassify: async () => {},
            reports: async () => ({ settings: DEFAULT_SETTINGS, history: [] }),
            begin: async () => {},
            finish: async (_id, result) => events.push([result.status, kind]),
            release: async () => events.push(["release", kind]),
          };
        },
      },
      storage: {
        async sweepUploads() {},
        async uploadDatabase() {
          if (failure === "database") throw new BackupError("dump_failed");
          return { bytes: 24, object: {} };
        },
        async uploadContent() {
          if (failure === "files") throw new BackupError("archive_failed");
          return { bytes: 24, fileCount: 1, skipped: 0 };
        },
        async retainVerified() {},
      },
      versionOf: async () => "8.0.45", clientVersion: async () => "8.0.45",
      dump: () => ({ async close() {} }), archive: () => ({ async close() {} }),
    });
    await service.tick();
    assert.deepEqual(events, ["database", "files"].flatMap((kind) =>
      [["acquire", kind], [kind === failure ? "failed" : "succeeded", kind], ["release", kind]]));
  });
}

for (const mismatch of [false, true]) {
  test(`files manifest requires stored archive verification (mismatch=${mismatch})`, async () => {
    const source = Buffer.from("example archive");
    const attempt = { id: backupStamp(t0), token: "fixture-token" };
    const calls = [];
    const client = {
      async send({ constructor, input }) {
        calls.push(constructor.name);
        switch (constructor.name) {
          case "CreateMultipartUploadCommand":
            assert.equal(input.ContentType, "application/zip");
            return { UploadId: "fixture" };
          case "UploadPartCommand": return { ETag: "fixture-part" };
          case "CompleteMultipartUploadCommand":
            assert.equal(input.IfNoneMatch, "*");
            return {};
          case "HeadObjectCommand": return {
            ContentLength: source.length, ETag: "fixture-archive", Metadata: { "backup-token": attempt.token },
          };
          case "GetObjectCommand":
            assert.equal(input.IfMatch, "fixture-archive");
            return { Body: Readable.from([mismatch ? Buffer.alloc(source.length) : source]) };
          case "PutObjectCommand":
            assert.equal(input.IfNoneMatch, "*");
            assert.equal(input.Key, "example/ghost-content/fixture-token/content-20280131T111213Z.json");
            assert.equal(JSON.parse(input.Body).fileCount, 2);
            return { ETag: "fixture-manifest" };
          default: assert.fail(constructor.name);
        }
      },
    };
    const stream = { body: [source], report: () => ({ fileCount: 2, skipped: { changed: 1 }, examples: [] }) };
    const storage = createBackupStorage({ bucket: "fixture-bucket", prefix: "example" }, client);
    const latest = storage.uploadContent(attempt, stream, async () => {}, new AbortController().signal);
    if (mismatch) {
      await assert.rejects(latest, { code: "storage_verify" });
      assert.equal(calls.at(-1), "GetObjectCommand");
    } else {
      const result = await latest;
      assert.equal(result.bytes, source.length);
      assert.equal(result.skipped, 1);
      assert.match(result.sha256, /^[0-9a-f]{64}$/);
      assert.equal(calls.at(-1), "PutObjectCommand");
    }
  });
}

test("routes enforce the Ghost session role and same origin on each action", async (context) => {
  const upstream = createServer((req, res) => {
    assert.equal(req.url, "/ghost/api/admin/users/me/?include=roles");
    assert.equal(req.headers.authorization, undefined);
    const role = req.headers.cookie?.split("=")[1];
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ users: [{ roles: [{ name: role }] }] }));
  }).listen(0, "127.0.0.1");
  await once(upstream, "listening");
  context.after(() => upstream.close());
  const calls = [];
  const backups = {
    schedule: () => () => {},
    async status(_id, kind) { calls.push("status " + kind); return {}; },
    async save(_settings, kind) { calls.push("save " + kind); return {}; },
    async start(_trigger, kind) { calls.push("start " + kind); return { outcome: "started", id: "20280131T111213Z" }; },
    async confirmShrink(id) { calls.push("confirm " + id); return {}; },
  };
  const canonical = "https://publication.example";
  const studio = createStudioServer({ origin: `http://127.0.0.1:${upstream.address().port}`, canonical, backups })
    .listen(0, "127.0.0.1");
  await once(studio, "listening");
  context.after(() => studio.close());
  const address = `http://127.0.0.1:${studio.address().port}/admin/gathered-type/landing/backups`;
  const call = (role, method = "GET", resource = "", origin = canonical, input = {}) => fetch(address + resource, {
    method, headers: {
      Origin: origin, Authorization: "Ghost fixture-integration", ...(role ? { Cookie: "ghost-admin-api-session=" + role } : {}),
      "Content-Type": "application/json",
    }, body: method === "POST" ? JSON.stringify(input) : undefined,
  }).then(async (response) => { await response.arrayBuffer(); return response.status; });
  assert.equal(await call(null), 403);
  for (const role of ["Editor", "Author", "Contributor"]) {
    assert.equal(await call(role), 403);
    assert.equal(await call(role, "GET", "/settings"), 403);
    assert.equal(await call(role, "POST"), 403);
    assert.equal(await call(role, "POST", "/run"), 403);
    assert.equal(await call(role, "GET", "?kind=files"), 403);
    assert.equal(await call(role, "POST", "?kind=files"), 403);
    assert.equal(await call(role, "POST", "/run?kind=files"), 403);
    assert.equal(await call(role, "POST", "/confirm-shrink", canonical, { id: "20280131T111213Z" }), 403);
  }
  assert.equal(await call("Owner", "POST", "", "https://other.example"), 403);
  assert.deepEqual(calls, []);
  const page = await fetch(address + "/settings", { headers: { Cookie: "ghost-admin-api-session=Owner" } });
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  assert.match(await page.text(), /src="\/admin\/gathered-type\/landing\/database-backups\.mjs"/);
  assert.equal(await call("Owner"), 200);
  assert.equal(await call("Administrator", "POST"), 200);
  assert.equal(await call("Owner", "POST", "/run"), 200);
  assert.equal(await call("Owner", "POST", "/run?kind=files", "https://other.example"), 403);
  assert.equal(await call("Owner", "POST", "/run?kind=invalid"), 400);
  assert.equal(await call("Owner", "GET", "?run=20280131T111213Z&kind=files"), 200);
  assert.equal(await call("Administrator", "POST", "?kind=files"), 200);
  assert.equal(await call("Owner", "POST", "/run?kind=files"), 200);
  assert.equal(await call("Owner", "POST", "/confirm-shrink", "https://other.example", { id: "20280131T111213Z" }), 403);
  assert.equal(await call("Owner", "POST", "/confirm-shrink"), 400);
  assert.equal(await call("Administrator", "POST", "/confirm-shrink", canonical, { id: "20280131T111213Z" }), 200);
  assert.deepEqual(calls, ["status database", "save database", "start database", "status files", "save files",
    "start files", "confirm 20280131T111213Z"]);
});
