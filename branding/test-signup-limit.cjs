// Run inside the built Ghost image with a disposable MySQL database on an isolated Docker network.
const assert = require('node:assert/strict');
const path = require('node:path');
const root = '/var/lib/ghost/current';
const knex = require(require.resolve('knex', { paths: [root] }))({
  client: 'mysql2', connection: { host: 'signup-db', user: 'root', database: 'signup_limit_test' },
});
const dir = path.join(root, 'core/server/services/members/members-api/controllers');
const reserve = require(path.join(dir, 'signup-limit.cjs'));
(async () => {
  await knex.schema.createTable('brute', t => {
    t.string('key').primary();
    for (const col of ['firstRequest', 'lastRequest', 'lifetime']) t.bigInteger(col);
    t.integer('count');
  });
  let time = Date.now();
  const attempt = email => reserve(knex, email, () => time);
  const address = 'reader@example.test';
  assert.equal((await Promise.all(Array.from({length: 8}, () => attempt(address)))).filter(Boolean).length, 1);
  assert.equal(await attempt(address.toUpperCase()), false);
  assert.equal(await attempt('other@example.test'), true);
  time += 60_000;
  assert.equal(await attempt(address), true);
  time += 60_000;
  assert.equal(await attempt(address), true);
  time += 60_000;
  assert.equal(await attempt(address), false);
  assert.ok((await knex('brute').select('key')).every(row => !row.key.includes('@')));
  time += 24 * 60 * 60_000;
  assert.equal(await attempt(address), true);
  // Exercise the installed Ghost handoff as well. Replace only its database
  // singleton and outbound mail operation with the isolated test dependencies.
  const dbPath = require.resolve(path.join(root, 'core/server/data/db'));
  require.cache[dbPath] = { exports: { knex } };
  const Router = require(path.join(dir, 'router-controller.js'));
  let sends = 0;
  const context = {
    _allowSelfSignup: () => true,
    _settingsCache: { get: () => [] },
    _validateNewsletters: async () => [],
    _memberAttributionService: { getAttribution: async () => null },
    _sendEmailWithMagicLink: async () => { sends++; },
  };
  const fromSite = label => Router.prototype._handleSignup.call(context,
    { body: { emailType: 'signup', labels: [label] } }, 'origin@example.test');
  await fromSite('Publication.example');
  await assert.rejects(fromSite('Another Publication'), { statusCode: 429 });
  assert.equal(sends, 1);
  console.log('Signup cooldown, daily quota, independent recipients and expiry passed');
})().finally(() => knex.destroy());
