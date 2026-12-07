// Mounted into the previous Studio image after the current image's fixture.
import assert from "node:assert/strict";
import { backupsFromEnvironment } from "./backups.mjs";

const service = backupsFromEnvironment({
  BACKUP_S3_ENDPOINT: "http://backup-fixture-s3:9000",
  BACKUP_S3_BUCKET: "fixture-database-archives",
  BACKUP_S3_PREFIX: "example/previous-image",
  BACKUP_S3_ACCESS_KEY_ID: "backup-fixture-user",
  BACKUP_S3_SECRET_ACCESS_KEY: "backup-fixture-password",
  BACKUP_MYSQL_STATE_DATABASE: "backup_fixture_state",
  BACKUP_MYSQL_GHOST_HOST: "backup-fixture-ghost",
  BACKUP_MYSQL_GHOST_DATABASE: "story_database",
  BACKUP_MYSQL_GHOST_USER: "fixture_reader",
  BACKUP_MYSQL_GHOST_PASSWORD: "fixture-source-GHOST",
  BACKUP_MYSQL_BRIDGE_HOST: "backup-fixture-bridge",
  BACKUP_MYSQL_BRIDGE_DATABASE: "dispatch_database",
  BACKUP_MYSQL_BRIDGE_USER: "fixture_reader",
  BACKUP_MYSQL_BRIDGE_PASSWORD: "fixture-source-BRIDGE",
});
const status = await service.status();
assert.equal(status.canRun, true);
assert.ok(status.lastSuccess?.bytes > 0);
assert.equal(status.settings.retention, 1);
const run = await service.start("manual");
assert.equal(run.outcome, "started");
assert.equal((await run.completion).status, "succeeded");
assert.equal((await service.status(run.id)).run.status, "succeeded");
console.log("Rollback passed: previous Studio image read existing v1 history and wrote a two-database backup against the upgraded state schema.");
