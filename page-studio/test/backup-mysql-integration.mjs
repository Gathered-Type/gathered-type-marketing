// The paired shell script provisions and removes the local Docker fixtures.
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import mysql from "mysql2/promise";
import { backupStamp, HOUR } from "../backup-policy.mjs";
import { createMysqlStore, sourceVersion } from "../backup-mysql.mjs";
import { createBackupService } from "../backups.mjs";

const { FIXTURE_CLIENT_VERSION, FIXTURE_GHOST_PORT, FIXTURE_BRIDGE_PORT, FIXTURE_ROOT_PASSWORD,
  FIXTURE_GHOST_PASSWORD, FIXTURE_BRIDGE_PASSWORD, FIXTURE_GHOST_GRANTS, FIXTURE_BRIDGE_GRANTS,
  FIXTURE_GHOST_USER, FIXTURE_BRIDGE_USER, FIXTURE_BRIDGE_DATABASE } = process.env;
assert.ok(FIXTURE_CLIENT_VERSION && FIXTURE_GHOST_PORT && FIXTURE_BRIDGE_PORT && FIXTURE_ROOT_PASSWORD &&
  FIXTURE_GHOST_PASSWORD && FIXTURE_BRIDGE_PASSWORD && FIXTURE_GHOST_GRANTS && FIXTURE_BRIDGE_GRANTS &&
  FIXTURE_GHOST_USER && FIXTURE_BRIDGE_USER && FIXTURE_BRIDGE_DATABASE,
  "Run backup-mysql-integration.sh");
const local = { host: "127.0.0.1", ssl: { rejectUnauthorized: false } };
const ghost = { ...local, port: Number(FIXTURE_GHOST_PORT), user: FIXTURE_GHOST_USER, password: FIXTURE_GHOST_PASSWORD, database: "ghost" };
const bridge = { ...local, port: Number(FIXTURE_BRIDGE_PORT), user: FIXTURE_BRIDGE_USER, password: FIXTURE_BRIDGE_PASSWORD, database: FIXTURE_BRIDGE_DATABASE };
const root = (port) => mysql.createConnection({ ...local, port, user: "root", password: FIXTURE_ROOT_PASSWORD });
const ghostAdmin = await root(ghost.port);
const bridgeAdmin = await root(bridge.port);
const state = createMysqlStore({ ...ghost, database: "marketing_backups" });
let now = Date.now();
let dumps = 0;
let pauseDump;
let paused;

const service = createBackupService({
  state, prefix: "fixture", sources: [ghost, bridge], databasesReady: true, contentScope: "0".repeat(64),
  now: () => now, clientVersion: async () => FIXTURE_CLIENT_VERSION,
  dump(_source, signal) {
    dumps++;
    async function* bytes() {
      if (pauseDump) {
        paused();
        await once(signal, "abort");
        signal.throwIfAborted();
      }
      yield Buffer.from("fixture dump");
    }
    return { body: bytes(), close: async () => {} };
  },
  storage: {
    async uploadDatabase(key, body, assertHeld, _signal, token) {
      let size = 0;
      for await (const chunk of body) size += chunk.length;
      await assertHeld();
      return { bytes: size, object: { key, etag: "fixture-etag", token } };
    },
    sweepUploads: async () => {},
    retainVerified: async () => {},
  },
});

function documentedGrant(file, privilege) {
  for (const [sql, privileges, scope, account] of readFileSync(file, "utf8").matchAll(/^GRANT (.+) ON (.+) TO (.+);$/gm)) {
    if (privileges.split(", ").includes(privilege)) return { sql, privileges, scope, account };
  }
  throw new Error("Documented grant missing: " + privilege);
}

async function withRevoked(admin, grant, privileges, check) {
  await admin.query(`REVOKE ${privileges} ON ${grant.scope} FROM ${grant.account}`);
  try { await check(); }
  finally { await admin.query(grant.sql); }
}

try {
  for (const [admin, file] of [[ghostAdmin, FIXTURE_GHOST_GRANTS], [bridgeAdmin, FIXTURE_BRIDGE_GRANTS]]) {
    for (const privilege of ["SELECT", "SHOW VIEW", "TRIGGER", "EVENT", "SHOW_ROUTINE"]) {
      const expected = "dump_grant_" + privilege.toLowerCase().replace(" ", "_");
      const grant = documentedGrant(file, privilege);
      await withRevoked(admin, grant, privilege, async () => {
        const run = await service.start("manual");
        assert.equal(run.outcome, "started");
        assert.equal((await run.completion).error, expected);
        assert.equal((await service.status(run.id)).run?.error, expected);
        assert.equal(dumps, 0, "Neither database should dump until both accounts pass");
        console.log(`Real MySQL preflight rejected missing ${privilege} on ${grant.scope} before either dump`);
      });
    }
  }
  const ghostScope = documentedGrant(FIXTURE_GHOST_GRANTS, "SELECT").scope;
  const showRoutine = documentedGrant(FIXTURE_GHOST_GRANTS, "SHOW_ROUTINE");
  await assert.rejects(ghostAdmin.query(showRoutine.sql.replace("ON *.*", "ON " + ghostScope)), { errno: 3619 });
  const bridgeScope = documentedGrant(FIXTURE_BRIDGE_GRANTS, "SELECT");
  await withRevoked(bridgeAdmin, bridgeScope, bridgeScope.privileges, async () => {
    const run = await service.start("manual");
    assert.equal((await run.completion).error, "dump_grant_select");
    assert.equal(dumps, 0);
  });
  console.log("A backup account without any bridge schema grants still produced a SELECT diagnostic");

  await ghostAdmin.query("CREATE DATABASE marketingXbackups");
  await ghostAdmin.query("CREATE TABLE marketingXbackups.protected (id INT PRIMARY KEY)");
  const ghostReader = await mysql.createConnection({ ...ghost, database: undefined });
  try {
    const denied = (error) => [1044, 1142].includes(error.errno);
    await assert.rejects(ghostReader.query("CREATE TABLE marketingXbackups.fixture_write (id INT)"), denied);
    await assert.rejects(ghostReader.query("INSERT INTO marketingXbackups.protected VALUES (1)"), denied);
    await assert.rejects(ghostReader.query("UPDATE marketingXbackups.protected SET id=2"), denied);
  } finally { await ghostReader.end(); }
  console.log("The documented state grants denied CREATE, INSERT and UPDATE in marketingXbackups");

  const [[{ identity }]] = await ghostAdmin.query("SELECT USER() AS identity");
  const peer = identity.slice(identity.lastIndexOf("@") + 1);
  const wildcard = peer[0] + "_%";
  for (const [user, host] of [["fixture'user", "%"], ["FiXtUrE\\'@User", wildcard], ["MiXeDCase", peer.toUpperCase()]]) {
    await ghostAdmin.query("CREATE USER ?@? IDENTIFIED BY ? REQUIRE SSL", [user, host, FIXTURE_GHOST_PASSWORD]);
    const target = mysql.format("?@?", [user, host]);
    for (const grant of [documentedGrant(FIXTURE_GHOST_GRANTS, "SELECT"), showRoutine]) {
      await ghostAdmin.query(grant.sql.replace(grant.account, target));
    }
    const account = { ...ghost, user };
    const conn = await mysql.createConnection(account);
    try {
      const [[{ effective }]] = await conn.query("SELECT CURRENT_USER() AS effective");
      assert.equal(effective.slice(0, effective.lastIndexOf("@")), user);
      assert.equal(effective.slice(effective.lastIndexOf("@") + 1).toLowerCase(), host.toLowerCase());
    } finally { await conn.end(); }
    assert.match(await sourceVersion(account, AbortSignal.timeout(5000)), /^8\.4\.\d+\b/);
  }
  await ghostAdmin.query("CREATE USER ?@? IDENTIFIED BY ? REQUIRE SSL", ["mixedcase", peer, FIXTURE_GHOST_PASSWORD]);
  await ghostAdmin.query(`GRANT SELECT ON ${ghostScope} TO ?@?`, ["mixedcase", peer]);
  await assert.rejects(sourceVersion({ ...ghost, user: "mixedcase" }, AbortSignal.timeout(5000)), { code: "dump_grant_show_view" });
  console.log("Real account preflight matched quoted, backslashed, @ and mixed-case usernames, including a case-distinct account, with %, _% and literal hosts");

  const stateGrant = documentedGrant(FIXTURE_GHOST_GRANTS, "CREATE");
  const [[before]] = await ghostAdmin.query("SELECT COUNT(*) AS runs FROM marketing_backups.backup_runs");
  for (const privilege of stateGrant.privileges.split(", ")) {
    await withRevoked(ghostAdmin, stateGrant, privilege, async () => {
      const expected = "state_grant_" + privilege.toLowerCase();
      const status = await service.status();
      assert.equal(status.stateError, expected);
      assert.equal(status.canRun, false);
      await assert.rejects(service.start("manual"), { code: expected });
      await assert.rejects(service.save({ frequency: "daily", retention: 12 }), { code: expected });
      assert.equal(dumps, 0);
      const [[after]] = await ghostAdmin.query("SELECT COUNT(*) AS runs FROM marketing_backups.backup_runs");
      assert.equal(after.runs, before.runs);
      console.log(`The admin status named missing state ${privilege} without adding a run row`);
    });
  }

  pauseDump = true;
  const uploadStarted = new Promise((resolve) => { paused = resolve; });
  const lost = await service.start("manual");
  assert.equal(lost.outcome, "started");
  const enteredUpload = await Promise.race([uploadStarted.then(() => true), lost.completion.then(() => false)]);
  assert.ok(enteredUpload, "The backup did not reach the upload before the lock-loss test");
  const [[lock]] = await ghostAdmin.query(`SELECT threads.PROCESSLIST_ID AS id
    FROM performance_schema.metadata_locks AS locks
    JOIN performance_schema.threads AS threads ON threads.THREAD_ID = locks.OWNER_THREAD_ID
    WHERE locks.OBJECT_TYPE = 'USER LEVEL LOCK' AND locks.LOCK_STATUS = 'GRANTED'`);
  assert.ok(Number.isSafeInteger(lock?.id));
  await ghostAdmin.query("KILL CONNECTION " + lock.id);
  assert.equal((await lost.completion).error, "lock_lost");
  const recorded = (await service.status(lost.id)).run;
  assert.equal(recorded.status, "failed");
  assert.equal(recorded.error, "lock_lost");

  pauseDump = false;
  const next = await service.start("manual");
  assert.equal(next.outcome, "started");
  const nextResult = await next.completion;
  assert.equal(nextResult.status, "succeeded", JSON.stringify(nextResult));
  assert.equal((await service.status(next.id)).run.managed, true);
  console.log("KILL CONNECTION recorded lock_lost on a fresh session and an immediate subsequent backup succeeded");

  const stranded = backupStamp(now + 100000);
  const lockForCrash = await state.acquire();
  assert.ok(lockForCrash);
  try {
    await lockForCrash.begin(stranded, "manual", now);
    now += HOUR - 1;
    assert.equal((await service.status(stranded)).running.id, stranded);
    now++;
    assert.equal((await service.status(stranded)).running.id, stranded, "Status must respect the active MySQL lock");
  } finally {
    // A process exit releases its MySQL session but cannot finalize the row.
    await lockForCrash.release();
  }
  const expired = await service.status(stranded);
  assert.equal(expired.running, undefined);
  assert.equal(expired.run.status, "failed");
  assert.equal(expired.run.error, "interrupted");
  assert.equal(expired.canRun, true);
  const recovered = await service.start("manual");
  assert.equal(recovered.outcome, "started");
  assert.equal((await recovered.completion).status, "succeeded");
  const interrupted = (await service.status(stranded)).run;
  assert.equal(interrupted.status, "failed");
  assert.equal(interrupted.error, "interrupted");
  console.log("Status kept the active lock at the deadline, reclassified the abandoned run on read, and allowed a new run");
} finally {
  await Promise.all([ghostAdmin.end(), bridgeAdmin.end()]);
}
