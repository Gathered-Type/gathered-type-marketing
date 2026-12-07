// Run with backup-e2e.sh on the isolated fixture network.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { createServer, request } from "node:http";
import { createWriteStream } from "node:fs";
import { chmod, mkdir, mkdtemp, open, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import { createGunzip } from "node:zlib";
import { promisify } from "node:util";
import mysql from "mysql2/promise";
import {
  AbortMultipartUploadCommand, CreateBucketCommand, CreateMultipartUploadCommand, GetObjectCommand, HeadObjectCommand, ListMultipartUploadsCommand, ListObjectsV2Command, ListPartsCommand, PutObjectCommand, S3Client,
} from "@aws-sdk/client-s3";
import { backupsFromEnvironment } from "./backups.mjs";
import { backupStamp, contentKey } from "./backup-policy.mjs";
import { CONTENT_PART_SIZE, createBackupStorage } from "./backup-storage.mjs";

const exec = promisify(execFile);

const bucket = "fixture-database-archives";
const prefix = "example/nightly";
const endpoint = "http://backup-fixture-s3:9000";
const credentials = { accessKeyId: "backup-fixture-user", secretAccessKey: "backup-fixture-password" };
const dbs = [
  { kind: "GHOST", host: "backup-fixture-ghost", name: "story_database", root: "fixture-root-ghost" },
  { kind: "BRIDGE", host: "backup-fixture-bridge", name: "dispatch_database", root: "fixture-root-bridge" },
];
const env = {
  BACKUP_S3_ENDPOINT: endpoint, BACKUP_S3_BUCKET: bucket, BACKUP_S3_PREFIX: prefix,
  BACKUP_S3_ACCESS_KEY_ID: credentials.accessKeyId, BACKUP_S3_SECRET_ACCESS_KEY: credentials.secretAccessKey,
  BACKUP_MYSQL_STATE_DATABASE: "backup_fixture_state",
};
for (const { kind, host, name } of dbs) {
  const key = "BACKUP_MYSQL_" + kind;
  Object.assign(env, { [key + "_HOST"]: host, [key + "_DATABASE"]: name,
    [key + "_USER"]: "fixture_reader", [key + "_PASSWORD"]: "fixture-source-" + kind });
}
const s3 = new S3Client({ endpoint, credentials, region: "auto", forcePathStyle: true });
const send = (Command, input = {}) => s3.send(new Command({ Bucket: bucket, ...input }));
const key = (database, id) => `${prefix}/${database}-${id}.sql.gz`;
const options = (db) => ({
  host: db.host, user: "root", password: db.root, ssl: { rejectUnauthorized: false }, connectTimeout: 5000,
});

const connections = [];
const wrappers = await mkdtemp(join(tmpdir(), "backup-e2e-"));
const originalPath = process.env.PATH;
const fixture = "/fixture-content";
const themeId = "1234567890abcdef12345678";
const themeName = "fixture-theme";
const themeFile = `themes/${themeName}/package.json`;
const themePackage = Buffer.from(JSON.stringify({ name: themeName }));
const marker = join(fixture, ".studio-content-id");
const matchesFileKey = (id, suffix = "zip") => (key) =>
  key.endsWith(`/content-${id}.${suffix}`);
const filePair = async (id) => (await list()).filter((key) =>
  ["zip", "json"].some((suffix) => matchesFileKey(id, suffix)(key)));
const activeUploads = async () => (await send(ListMultipartUploadsCommand)).Uploads ?? [];
const list = async () => ((await send(ListObjectsV2Command)).Contents ?? []).map(({ Key }) => Key).sort();

async function waitForPart(key, bytes) {
  const matches = typeof key === "function" ? key : (candidate) => candidate === key;
  for (let n = 0; n < 600; n++) {
    const upload = (await activeUploads()).find(({ Key }) => matches(Key));
    if (upload) {
      const { Parts } = await send(ListPartsCommand, { Key: upload.Key, UploadId: upload.UploadId });
      if (Parts?.some(({ Size }) => Size >= bytes)) return upload.Key;
    }
    await delay(20);
  }
  assert.fail("Expected an in-flight multipart upload with a full part: " + key);
}

async function fixtureFile(path, bytes) {
  const file = await open(join(fixture, path), "w");
  try {
    await file.truncate(bytes);
    await file.write(Buffer.from([0, 253, 128]), 0, 3, bytes - 3);
  } finally { await file.close(); }
}

async function exerciseContent(service, expectedDatabaseKeys) {
  const expectedFiles = {
    "files/- leading & notes 🎒.bin": Buffer.from([0, 255, 128]),
    'files/quote " tab\t line\nbreak.txt': Buffer.from("literal names"),
    "images/cover.png": Buffer.from("fixture image"),
    "settings/redirects.yaml": Buffer.from("301:\n  /one: /two\n"),
    "settings/routes.yaml": Buffer.from("routes: {}\n"),
    "themes/example/index.hbs": Buffer.from("<p>Example theme</p>"),
    [themeFile]: themePackage,
  };
  const expectedDirs = ["files", "files/empty", "images", "media", "settings", "themes", "themes/example", `themes/${themeName}`];
  for (const path of [...expectedDirs, "data", "logs", "images/size", "themes/example/node_modules"]) {
    await mkdir(join(fixture, path), { recursive: true });
  }
  for (const [path, bytes] of Object.entries(expectedFiles)) await writeFile(join(fixture, path), bytes);
  await writeFile(marker, themeId + "\n");
  for (const path of ["data/local.sqlite", "logs/runtime.log", "files/cache.db-wal",
    "images/size/generated.png", "themes/example/node_modules/dependency.js"]) {
    await writeFile(join(fixture, path), "excluded fixture");
  }
  await symlink("/etc/passwd", join(fixture, "media/outside-link"));
  await symlink("../themes/example", join(fixture, "files/directory-link"));
  await exec("mkfifo", [join(fixture, "media/named-pipe")]);
  await writeFile(join(fixture, "files/back\\slash"), "unsafe name");
  const changing = "images/changing.bin";
  const large = "media/large-video.bin";
  const largeBytes = 2 * CONTENT_PART_SIZE + 117;
  await fixtureFile(changing, 4 * CONTENT_PART_SIZE + 13);
  await fixtureFile(large, largeBytes);

  const initial = await service.status();
  assert.equal(initial.files.content, "ready");
  assert.deepEqual(initial.files.settings, { frequency: "off", retention: 2 });
  assert.deepEqual(initial.settings, { frequency: "off", retention: 2 });
  assert.equal((await service.start("scheduled", "files")).outcome, "not_due");
  await service.save({ frequency: "monthly", retention: 2 }, "files");
  const run = await service.start("scheduled", "files");
  assert.equal(run.outcome, "started");
  const archiveKey = await waitForPart(matchesFileKey(run.id), CONTENT_PART_SIZE);
  const reportKey = archiveKey.replace(/\.zip$/, ".json");
  await truncate(join(fixture, changing), 3);
  assert.equal((await backupsFromEnvironment(env).start("manual")).outcome, "already_running");
  const result = await run.completion;
  assert.equal(result.status, "succeeded", JSON.stringify(result));
  assert.equal(result.fileCount, Object.keys(expectedFiles).length + 1);
  assert.equal(result.skipped, 8);
  assert.equal(result.warning, undefined);
  assert.equal((await service.start("scheduled", "files")).outcome, "not_due");
  const status = await service.status(run.id, "files");
  assert.equal(status.files.run.sha256, result.sha256);
  assert.equal(status.files.run.bytes, result.bytes);
  assert.equal(status.files.run.status, "succeeded");
  const head = await send(HeadObjectCommand, { Key: archiveKey });
  const partCount = Number(head.ETag.match(/-(\d+)"/)?.[1]);
  assert.ok(partCount >= 3, "the stable media alone spans at least three parts");

  const archive = join(wrappers, `content-${run.id}.zip`);
  const report = join(wrappers, `content-${run.id}.json`);
  const manifestObject = await send(GetObjectCommand, { Key: reportKey });
  const manifestJson = await manifestObject.Body.transformToString();
  const manifest = JSON.parse(manifestJson);
  assert.deepEqual(manifest.skipped, { changed: 1, excluded: 3, unsupported_type: 3, unsafe_name: 1 });
  assert.ok(manifest.examples.some(({ name, reason }) => name === changing && reason === "changed"));
  await writeFile(report, manifestJson);
  const archiveObject = await send(GetObjectCommand, { Key: archiveKey });
  await pipeline(archiveObject.Body, createWriteStream(archive, { mode: 0o600 }));
  await exec("bash", ["/fixture/verify-files.sh"], { env: { ...process.env, ARCHIVE: archive, REPORT: report } });

  const restore = join(wrappers, "restore-files");
  await mkdir(restore);
  await exec("python3", ["-m", "zipfile", "-e", archive, restore]);
  const comparison = `
import json, os, sys
root = sys.argv[1]
files, dirs = [], []
for folder, children, filenames in os.walk(root):
    dirs.extend(os.path.relpath(os.path.join(folder, name), root) for name in children)
    files.extend(os.path.relpath(os.path.join(folder, name), root) for name in filenames)
assert sorted(dirs) == sorted(json.loads(sys.argv[2])), dirs
assert sorted(files) == sorted(json.loads(sys.argv[3])), files
`;
  await exec("python3", ["-c", comparison, restore, JSON.stringify(expectedDirs), JSON.stringify([...Object.keys(expectedFiles), large])]);
  for (const path of [...Object.keys(expectedFiles), large]) {
    await exec("cmp", [join(fixture, path), join(restore, path)]);
  }
  assert.deepEqual(await list(), [...expectedDatabaseKeys, archiveKey, reportKey].sort());

  const unrelatedFilesKey = archiveKey + ".copy";
  await send(PutObjectCommand, { Key: unrelatedFilesKey, Body: "fixture" });
  await rm(join(fixture, changing));
  const next = await service.start("manual", "files");
  assert.equal((await next.completion).status, "succeeded");
  assert.deepEqual(await list(), [...expectedDatabaseKeys, archiveKey, reportKey, unrelatedFilesKey, ...await filePair(next.id)].sort());
  const latest = await successfulFiles(service);
  const pruned = (await service.status(run.id, "files")).files.run;
  assert.equal(pruned.pruned, true);
  assert.equal(pruned.unmanaged, undefined);
  const currentKeys = [...expectedDatabaseKeys, unrelatedFilesKey, ...await filePair(next.id), ...await filePair(latest.id)].sort();
  assert.deepEqual(await list(), currentKeys);

  await writeFile(join(wrappers, "python3"), `#!/bin/sh
head -c ${CONTENT_PART_SIZE} /dev/zero
sleep 5
exit 7
`, { mode: 0o700 });
  process.env.PATH = wrappers + ":" + originalPath;
  const failure = await service.start("manual", "files");
  await waitForPart(matchesFileKey(failure.id), CONTENT_PART_SIZE);
  assert.equal((await failure.completion).error, "archive_failed");
  process.env.PATH = originalPath;
  assert.deepEqual(await list(), currentKeys);
  assert.deepEqual((await send(ListMultipartUploadsCommand)).Uploads ?? [], []);
  console.log(`Ghost files → S3 → ZIP64 restore passed: ${result.fileCount} files, ${expectedDirs.length} directories, ${result.bytes} archive bytes, ${partCount} multipart parts, ${result.skipped} skips. Verified SHA-256, byte comparison, scheduling, cross-kind locking, upload abort and separate retention.`);
}
// Forward to local MinIO without altering the signed S3 request. Delays and
// failures are injected only for the particular request under test.
async function withStorageFault(fault, exercise) {
  const server = createServer((incoming, outgoing) => {
    const query = new URL(incoming.url, endpoint).searchParams;
    const result = fault(incoming.method, query);
    if (result === "unavailable") {
      incoming.resume();
      outgoing.writeHead(503).end();
      return;
    }
    const upstream = request(endpoint + incoming.url, { method: incoming.method, headers: incoming.headers }, async (response) => {
      if (result) await delay(result);
      if (outgoing.destroyed) return response.destroy();
      outgoing.writeHead(response.statusCode, response.headers);
      response.pipe(outgoing);
    });
    upstream.on("error", () => outgoing.destroy());
    outgoing.on("close", () => upstream.destroy());
    incoming.pipe(upstream);
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  try { await exercise({ ...env, BACKUP_S3_ENDPOINT: `http://127.0.0.1:${server.address().port}` }); }
  finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

async function resetContent(bind = true) {
  // The long-name fixture needs descriptor-relative removal too.
  await exec("python3", ["-c", `
import os, shutil, sys
for entry in os.scandir(sys.argv[1]):
    if entry.is_dir(follow_symlinks=False):
        shutil.rmtree(entry.path)
    else:
        os.unlink(entry.path)
`, fixture]);
  if (!bind) return;
  await mkdir(join(fixture, "images"));
  await mkdir(join(fixture, "settings"));
  await mkdir(join(fixture, "themes", themeName), { recursive: true });
  await writeFile(join(fixture, themeFile), themePackage);
  await writeFile(marker, themeId + "\n");
}

async function successfulFiles(service) {
  const run = await service.start("manual", "files");
  assert.equal(run.outcome, "started");
  const result = await run.completion;
  assert.equal(result.status, "succeeded", JSON.stringify(result));
  assert.equal((await filePair(run.id)).length, 2);
  return run;
}

function filesWorker(configuration) {
  return spawn(process.execPath, ["--input-type=module", "-e", `
    import { backupsFromEnvironment } from "./backups.mjs";
    const run = await backupsFromEnvironment().start("manual", "files");
    console.log(run.id);
    await run.completion;
  `], { env: { ...process.env, ...configuration }, stdio: ["ignore", "pipe", "inherit"] });
}

async function exerciseReview(service) {
  const cases = {
    async "incomplete capture preserves the last good pair"() {
      await fixtureFile("images/good", 1024 * 1024);
      await service.save({ frequency: "off", retention: 2 }, "files");
      const good = await successfulFiles(service);
      const goodKeys = await filePair(good.id);
      await mkdir(join(fixture, "media"));
      await fixtureFile("media/readable", 1024 * 1024);
      for (const path of ["images/good", "images"]) {
        await chmod(join(fixture, path), 0);
        try {
          const run = await service.start("manual", "files");
          assert.equal((await run.completion).error, "content_incomplete");
          const failed = (await service.status(run.id, "files")).files.run;
          assert.equal(failed.error, "content_incomplete");
          assert.equal(failed.problemPath, path);
          assert.equal(failed.unmanaged, undefined);
          assert.deepEqual(await filePair(run.id), []);
          assert.deepEqual(await filePair(good.id), goodKeys);
        } finally { await chmod(join(fixture, path), 0o755); }
      }
      await resetContent(false);
      await assert.rejects(service.start("manual", "files"), { code: "content_identity" });
      assert.deepEqual(await filePair(good.id), goodKeys);
    },
    async "an equal-sized copy of the marker and layout preserves the preceding capture"() {
      await connections[0].query("UPDATE backup_fixture_state.content_backup_settings SET retention = 1 WHERE id = 1");
      await writeFile(join(fixture, "images/cover"), "real");
      const good = await successfulFiles(service);
      const goodKeys = await filePair(good.id);
      await resetContent();
      await writeFile(join(fixture, "images/cover"), "copy");
      const copied = await successfulFiles(service);
      assert.equal((await service.status()).files.retentionHold, undefined);
      assert.deepEqual(await filePair(good.id), goodKeys);
      assert.equal((await filePair(copied.id)).length, 2);
    },
    async "a bound new site succeeds and another Ghost volume cannot replace it"() {
      await service.save({ frequency: "off", retention: 2 }, "files");
      await rm(join(fixture, "themes", themeName), { recursive: true });
      await symlink("/var/lib/ghost/current/content/themes/source", join(fixture, "themes/source"));
      await connections[0].execute("UPDATE settings SET value = ? WHERE id = ?", ["source", themeId]);
      try {
        const good = await successfulFiles(service);
        const goodKeys = await filePair(good.id);
        assert.equal((await service.status(good.id, "files")).files.run.fileCount, 0);
        const { Body } = await send(GetObjectCommand, { Key: goodKeys.find(matchesFileKey(good.id, "json")) });
        const manifest = JSON.parse(await Body.transformToString());
        assert.deepEqual(manifest.skipped, { bundled_theme: 1 });
        await writeFile(marker, "aaaaaaaaaaaaaaaaaaaaaaaa\n");
        await assert.rejects(service.start("manual", "files"), { code: "content_identity" });
        assert.equal((await service.status()).files.content, "identity");
        assert.deepEqual(await filePair(good.id), goodKeys);
      } finally {
        await connections[0].execute("UPDATE settings SET value = ? WHERE id = ?", [themeName, themeId]);
      }
    },
    async "a legitimate shrink holds pruning until explicitly accepted or recovered"() {
      await service.save({ frequency: "off", retention: 2 }, "files");
      await fixtureFile("images/large", 1024 * 1024);
      const good = await successfulFiles(service);
      const goodKeys = await filePair(good.id);
      await rm(join(fixture, "images/large"));
      const small = await successfulFiles(service);
      assert.equal((await service.status()).files.retentionHold, small.id);
      const nextSmall = await successfulFiles(service);
      assert.equal((await service.status()).files.retentionHold, nextSmall.id);
      assert.deepEqual(await filePair(good.id), goodKeys);
      await assert.rejects(service.confirmShrink(small.id), { code: "content_confirmation_stale" });
      assert.equal((await service.confirmShrink(nextSmall.id)).files.retentionHold, undefined);
      assert.deepEqual(await filePair(good.id), []);
      assert.equal((await filePair(nextSmall.id)).length, 2);

      await fixtureFile("images/large", 1024 * 1024);
      const restoredSize = await successfulFiles(service);
      await rm(join(fixture, "images/large"));
      const held = await successfulFiles(service);
      assert.equal((await service.status()).files.retentionHold, held.id);
      await fixtureFile("images/large", 1024 * 1024);
      const recovered = await successfulFiles(service);
      assert.equal((await service.status()).files.retentionHold, undefined);
      assert.equal((await filePair(recovered.id)).length, 2);
      assert.deepEqual(await filePair(restoredSize.id), []);
    },
    async "age sweep cleans unjournaled old uploads and preserves other keys"() {
      const stamp = backupStamp(Date.now());
      const orphan = contentKey(prefix, stamp, "zip", "a".repeat(32));
      const young = contentKey(prefix, stamp, "zip", "b".repeat(32));
      const unrelated = orphan + ".copy";
      const oldDatabase = await send(CreateMultipartUploadCommand, { Key: key(dbs[0].name, stamp) });
      const aged = await send(CreateMultipartUploadCommand, { Key: orphan });
      const foreign = await send(CreateMultipartUploadCommand, { Key: unrelated });
      const storage = createBackupStorage({ endpoint, bucket, prefix, region: "auto", ...credentials }, s3);
      await delay(100);
      const cutoff = Date.now();
      await delay(100);
      const fresh = await send(CreateMultipartUploadCommand, { Key: young });
      await storage.sweepUploads(dbs.map(({ name }) => name), { files: cutoff, database: cutoff },
        async () => {}, new AbortController().signal);
      const uploads = (await activeUploads()).map(({ UploadId }) => UploadId);
      assert.ok(!uploads.includes(aged.UploadId));
      assert.ok(!uploads.includes(oldDatabase.UploadId));
      assert.ok(uploads.includes(fresh.UploadId));
      assert.ok(uploads.includes(foreign.UploadId));
      await send(AbortMultipartUploadCommand, { Key: young, UploadId: fresh.UploadId });
      await send(AbortMultipartUploadCommand, { Key: unrelated, UploadId: foreign.UploadId });
    },
    async "a published pair without a receipt appears unmanaged and survives pruning"() {
      await service.save({ frequency: "off", retention: 2 }, "files");
      await withStorageFault((method, query) => method === "PUT" && !query.has("partNumber") ? 4000 : 0, async (faultEnv) => {
        const child = filesWorker(faultEnv);
        const exited = once(child, "exit");
        let id;
        let keys;
        try {
          id = String((await once(child.stdout, "data"))[0]).trim();
          for (let attempt = 0; attempt < 100; attempt++) {
            keys = await filePair(id);
            if (keys.length === 2) break;
            await delay(20);
          }
          assert.equal(keys.length, 2);
        } finally {
          child.kill("SIGKILL");
          await exited;
        }
        const replacement = backupsFromEnvironment(faultEnv);
        const interrupted = (await replacement.status(id, "files")).files.run;
        assert.equal(interrupted.error, "interrupted");
        assert.equal(interrupted.managed, false);
        assert.equal(interrupted.unmanaged, true);
        const next = await successfulFiles(replacement);
        assert.equal((await replacement.status(next.id, "files")).files.run.managed, true);
        assert.deepEqual(await filePair(id), keys);
      });
    },
    async "foreign pairs cannot count or be deleted"() {
      await fixtureFile("images/stable", 1024 * 1024);
      await service.save({ frequency: "off", retention: 2 }, "files");
      const good = await successfulFiles(service);
      const goodKeys = await filePair(good.id);
      const latest = good.id.replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/, "$1-$2-$3T$4:$5:$6Z");
      const intermediate = Date.parse(latest) + 1000;
      const foreign = ["20000101T000000Z", backupStamp(intermediate)].flatMap((id) =>
        ["zip", "json"].map((suffix) => contentKey(prefix, id, suffix)));
      for (const Key of foreign) await send(PutObjectCommand, { Key, Body: "unowned fixture" });
      await delay(Math.max(0, intermediate - Date.now() + 1100));
      const current = await successfulFiles(service);
      const stored = await list();
      for (const key of [...foreign, ...goodKeys, ...await filePair(current.id)]) assert.ok(stored.includes(key), key);
    },
    async "one-file capture survives a 700 ms multipart creation delay"() {
      await withStorageFault((method, query) => method === "POST" && query.has("uploads") ? 700 : 0,
        async (faultEnv) => successfulFiles(backupsFromEnvironment(faultEnv)));
    },
    async "a killed worker is reconciled at startup and retries immediately"() {
      await fixtureFile("images/large", 4 * CONTENT_PART_SIZE + 19);
      await withStorageFault((method, query) => method === "PUT" && query.get("partNumber") === "2" ? 3000 : 0, async (faultEnv) => {
        const child = filesWorker(faultEnv);
        const exited = once(child, "exit");
        let id;
        try {
          const [chunk] = await once(child.stdout, "data");
          id = String(chunk).trim();
          await waitForPart(matchesFileKey(id), CONTENT_PART_SIZE);
        } finally {
          child.kill("SIGKILL");
          await exited;
        }
        const replacement = backupsFromEnvironment(faultEnv);
        const stop = replacement.schedule();
        try {
          for (let n = 0; n < 100 && (await activeUploads()).some(({ Key }) => matchesFileKey(id)(Key)); n++) await delay(25);
          assert.equal((await replacement.status(id, "files")).files.run.error, "interrupted",
            "The replacement worker must mark the abandoned run interrupted.");
          assert.ok(!(await activeUploads()).some(({ Key }) => matchesFileKey(id)(Key)));
        } finally { stop(); }
        await writeFile(join(fixture, "images", "large"), Buffer.alloc(1024 * 1024));
        await successfulFiles(replacement);
      });
    },
    async "failed abort is retried when storage recovers"() {
      await fixtureFile("images/large", 3 * CONTENT_PART_SIZE + 17);
      let unavailable = true;
      await withStorageFault((method, query) => unavailable &&
        ((method === "PUT" && query.get("partNumber") === "2") || (method === "DELETE" && query.has("uploadId"))) ?
        "unavailable" : 0, async (faultEnv) => {
        const service = backupsFromEnvironment(faultEnv);
        const then = await service.start("manual", "files");
        const result = await then.completion;
        assert.equal(result.warning, "storage_cleanup");
        assert.ok((await activeUploads()).some(({ Key }) => matchesFileKey(then.id)(Key)));
        unavailable = false;
        await writeFile(join(fixture, "images", "large"), Buffer.alloc(1024 * 1024));
        await successfulFiles(service);
        assert.ok(!(await activeUploads()).some(({ Key }) => matchesFileKey(then.id)(Key)),
          "The next run must clear the abandoned multipart upload.");
      });
    },
    async "long paths are reported and the remaining archive extracts"() {
      await fixtureFile("images/short", 1024 * 1024);
      await exec("python3", ["-c", `
import os, sys
parent = os.open(sys.argv[1], os.O_DIRECTORY)
for _ in range(19):
    name = "x" * 240
    os.mkdir(name, dir_fd=parent)
    child = os.open(name, os.O_DIRECTORY, dir_fd=parent)
    os.close(parent)
    parent = child
os.close(os.open("leaf.txt", os.O_CREAT | os.O_WRONLY, 0o600, dir_fd=parent))
os.close(parent)
`, join(fixture, "images")]);
      const run = await successfulFiles(service);
      const [report, archive] = await filePair(run.id);
      const manifest = JSON.parse(await (await send(GetObjectCommand, { Key: report })).Body.transformToString());
      const downloaded = join(wrappers, "long-path.zip");
      await pipeline((await send(GetObjectCommand, { Key: archive })).Body, createWriteStream(downloaded));
      await exec("python3", ["-m", "zipfile", "-e", downloaded, join(wrappers, "long-restore")]);
      assert.deepEqual(manifest.skipped, { path_too_long: 1 });
      await exec("cmp", [join(fixture, "images/short"), join(wrappers, "long-restore/images/short")]);
    },
  };
  const failures = [];
  for (const [label, run] of Object.entries(cases)) {
    await resetContent();
    // Isolate each scenario from the prior recovery point and its shrink hold.
    await connections[0].query(`UPDATE backup_fixture_state.content_backup_objects
      SET archive_etag = NULL, manifest_etag = NULL`);
    try {
      await run();
      console.log("Review regression passed: " + label);
    } catch (error) {
      failures.push(error);
      console.error("Review regression failed: " + label + ": " + error.message);
    } finally {
      // The reviewed revision leaves the killed run marked running. Clear
      // fixture rows only after the assertions so each case can fail on its
      // own behavior when testing that revision.
      await connections[0].query(`UPDATE backup_fixture_state.content_backup_runs
        SET status = 'failed', error_code = 'interrupted', finished_at = ?
        WHERE status = 'running'`, [Date.now()]);
    }
  }
  if (failures.length) throw new AggregateError(failures, `${failures.length} review regressions failed`);
}

async function databaseAndFilesRoundTrip(service) {
  const first = await service.start("manual");
  assert.equal(first.outcome, "started");
  const firstResult = await first.completion;
  assert.equal(firstResult.status, "succeeded", JSON.stringify(firstResult));
  assert.ok(firstResult.bytes > 0);
  const expected = dbs.map((db) => key(db.name, first.id)).sort();
  assert.deepEqual(await list(), expected);

  for (const [i, db] of dbs.entries()) {
    const conn = connections[i];
    const restore = "restore_fixture";
    await conn.query("CREATE DATABASE restore_fixture CHARACTER SET utf8mb4");
    const { Body } = await send(GetObjectCommand, { Key: key(db.name, first.id) });
    const client = spawn("/fixture/mysql", [
      "--no-defaults", "--ssl-mode=REQUIRED", "--host=" + db.host,
      "--user=root", "--default-character-set=utf8mb4", restore,
    ], { stdio: ["pipe", "ignore", "inherit"], env: { MYSQL_PWD: db.root, LD_LIBRARY_PATH: "/fixture" } });
    const exited = new Promise((resolve, reject) => {
      client.once("error", reject);
      client.once("close", resolve);
    });
    const [, code] = await Promise.all([pipeline(Body, createGunzip(), client.stdin), exited]);
    assert.equal(code, 0);
    const [[note]] = await conn.query("SELECT label, HEX(content) AS content FROM restore_fixture.notes WHERE id = 1");
    assert.deepEqual(note, { label: "Résumé 🧪", content: "00FF80" });
    const [[view]] = await conn.query("SELECT label FROM restore_fixture.named_notes");
    assert.equal(view.label, note.label);
    const [[routineRows]] = await conn.query("CALL restore_fixture.stored_count()");
    assert.equal(routineRows[0]["COUNT(*)"], 1);
    const [triggers] = await conn.query("SHOW TRIGGERS FROM restore_fixture");
    const [events] = await conn.query("SHOW EVENTS FROM restore_fixture");
    assert.deepEqual(triggers.map(({ Trigger }) => Trigger), ["note_bi"]);
    assert.deepEqual(events.map(({ Name }) => Name), ["sample_event"]);
  }

  await connections[0].query("SET SESSION cte_max_recursion_depth = 30000");
  await connections[0].query(`INSERT INTO notes (id, label, content)
    WITH RECURSIVE seq AS (SELECT 2 AS id UNION ALL SELECT id + 1 FROM seq WHERE id < 24000)
    SELECT id, 'large fixture', RANDOM_BYTES(1024) FROM seq`);
  await writeFile(join(wrappers, "mysqldump"), `#!/bin/sh
if [ "$2" = "--version" ]; then exec /usr/local/bin/mysqldump "$@"; fi
/usr/local/bin/mysqldump "$@" 2>/dev/null | head -c 33554432
sleep 8
exit 25
`, { mode: 0o700 });
  process.env.PATH = wrappers + ":" + originalPath;
  const second = await service.start("manual");
  assert.equal(second.outcome, "started");
  await waitForPart(key(dbs[0].name, second.id), 8 * 1024 * 1024);
  assert.equal((await backupsFromEnvironment(env).start("manual")).outcome, "already_running");
  assert.equal((await backupsFromEnvironment(env).start("manual", "files")).outcome, "already_running");
  const failure = await second.completion;
  assert.equal(failure.error, "dump_failed");
  assert.deepEqual(await list(), expected);
  assert.deepEqual((await send(ListMultipartUploadsCommand)).Uploads ?? [], []);
  assert.equal((await service.status(second.id)).run?.error, "dump_failed");

  process.env.PATH = originalPath;
  await connections[0].query("DELETE FROM notes WHERE id > 1");
  const unrelated = expected[0] + ".copy";
  const foreign = dbs.map(({ name }) => key(name, "20000101T000000Z"));
  for (const Key of [unrelated, ...foreign]) await send(PutObjectCommand, { Key, Body: "fixture" });
  const third = await service.start("manual");
  const thirdResult = await third.completion;
  assert.equal(thirdResult.status, "succeeded", JSON.stringify(thirdResult));
  assert.equal(thirdResult.warning, undefined);
  const thirdKeys = dbs.map((db) => key(db.name, third.id));
  assert.deepEqual(await list(), [...expected, ...thirdKeys, unrelated, ...foreign].sort());
  const fourth = await service.start("manual");
  const fourthResult = await fourth.completion;
  assert.equal(fourthResult.status, "succeeded", JSON.stringify(fourthResult));
  assert.equal(fourthResult.warning, undefined);
  const retainedDatabaseKeys = [...thirdKeys, ...dbs.map((db) => key(db.name, fourth.id)), unrelated, ...foreign].sort();
  assert.deepEqual(await list(), retainedDatabaseKeys);
  assert.equal((await service.status(third.id)).run.managed, true);
  const pruned = (await service.status(first.id)).run;
  assert.equal(pruned.pruned, true);
  assert.equal(pruned.unmanaged, undefined);
  console.log("MySQL 8.0 → S3 → MySQL restore passed for both databases. A real interrupted dump uploaded a part, aborted it, left no final object, and preserved both earlier backups. A second Studio instance could not run concurrently. Retention removed the earlier set and kept an unrelated key.");
  await exerciseContent(service, retainedDatabaseKeys);
}

try {
  await send(CreateBucketCommand);
  for (const db of dbs) {
    const conn = await mysql.createConnection({ ...options(db), database: db.name });
    connections.push(conn);
    await conn.query(`CREATE USER 'fixture_reader'@'%' IDENTIFIED BY 'fixture-source-${db.kind}' REQUIRE SSL`);
    const grantSchema = db.name.replaceAll("_", "\\_");
    await conn.query(`GRANT SELECT, SHOW VIEW, TRIGGER, EVENT ON \`${grantSchema}\`.* TO 'fixture_reader'@'%'`);
    await conn.query("GRANT SHOW_ROUTINE ON *.* TO 'fixture_reader'@'%'");
    if (db.kind === "GHOST") {
      await conn.query("CREATE DATABASE backup_fixture_state CHARACTER SET utf8mb4");
      await conn.query("CREATE TABLE settings (id CHAR(24) PRIMARY KEY, `key` VARCHAR(64), value TEXT) ENGINE=InnoDB");
      await conn.execute("INSERT INTO settings VALUES (?, 'active_theme', ?)", [themeId, themeName]);
      await conn.query("GRANT CREATE, SELECT, INSERT, UPDATE ON `backup\\_fixture\\_state`.* TO 'fixture_reader'@'%'");
    }
    await conn.query("CREATE TABLE notes (id INT PRIMARY KEY, label VARCHAR(60), content VARBINARY(1024)) ENGINE=InnoDB");
    await conn.query("CREATE TRIGGER note_bi BEFORE INSERT ON notes FOR EACH ROW SET NEW.label = COALESCE(NEW.label, '')");
    await conn.query("CREATE VIEW named_notes AS SELECT label FROM notes");
    await conn.query("CREATE PROCEDURE stored_count() SELECT COUNT(*) FROM notes");
    await conn.query("CREATE EVENT sample_event ON SCHEDULE EVERY 1 DAY DISABLE DO SELECT 1");
    await conn.execute("INSERT INTO notes VALUES (?, ?, ?)", [1, "Résumé 🧪", Buffer.from([0, 255, 128])]);
  }

  const previous = backupsFromEnvironment(env);
  const defaults = await previous.status();
  assert.equal(defaults.settings.frequency, "monthly");
  assert.deepEqual(defaults.files.settings, { frequency: "off", retention: 3 });
  for (const table of ["backup_settings", "content_backup_settings"]) {
    await connections[0].query("INSERT INTO backup_fixture_state.?? VALUES (1, 'off', 1)", [table]);
  }
  const service = backupsFromEnvironment(env);
  const upgraded = await service.status();
  for (const [kind, settings, table] of [
    ["database", upgraded.settings, "backup_settings"],
    ["files", upgraded.files.settings, "content_backup_settings"],
  ]) {
    assert.deepEqual(settings, { frequency: "off", retention: 2 });
    const [[saved]] = await connections[0].query("SELECT retention FROM backup_fixture_state.??", [table]);
    assert.equal(saved.retention, 2);
    await assert.rejects(service.save({ frequency: "off", retention: 1 }, kind), { code: "invalid_settings" });
  }
  console.log("Both legacy retention settings migrated from one to two without changing their schedules.");
  // The main round trip also exercises a stale value in an already initialized worker.
  await connections[0].query("UPDATE backup_fixture_state.backup_settings SET retention = 1 WHERE id = 1");
  assert.equal((await service.start("scheduled")).outcome, "not_due");
  if (process.env.BACKUP_TEST_REVIEW_ONLY === "1") {
    await exerciseReview(service);
  } else {
    await databaseAndFilesRoundTrip(service);
    await exerciseReview(service);
  }
} finally {
  process.env.PATH = originalPath;
  await Promise.all(connections.map((connection) => connection.end()));
  await rm(wrappers, { recursive: true, force: true });
  s3.destroy();
}
