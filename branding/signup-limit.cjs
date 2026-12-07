// Installed beside the pinned Ghost member controller. All signup sources use
// this database, including public forms which reach Ghost through a proxy.
const { createHash } = require('node:crypto');

const minute = 60_000;
const day = 24 * 60 * minute;

module.exports = async function reserveSignup(knex, normalizedEmail, clock = Date.now) {
  const key = '__installation_signup_prefix__' + createHash('sha256').update(normalizedEmail.toLowerCase()).digest('hex');
  return knex.transaction(async trx => {
    const bucket = () => trx('brute').where({ key });
    // An upsert takes the write lock even when two first requests arrive at
    // once. It also leaves active counters untouched on a duplicate key.
    await trx('brute').insert({ key, count: 0, firstRequest: 0, lastRequest: 0, lifetime: 0 })
      .onConflict('key').merge(['key']);
    const row = await bucket().forUpdate().first();
    const now = clock();
    const active = Number(row.lifetime) > now;
    if (active && (row.count >= 3 || now - Number(row.lastRequest) < minute)) return false;
    await bucket().update({
      count: active ? row.count + 1 : 1,
      firstRequest: active ? row.firstRequest : now,
      lastRequest: now,
      // Ghost's brute-knex cleanup expects an absolute expiration in ms.
      lifetime: active ? row.lifetime : now + day,
    });
    return true;
  });
};
