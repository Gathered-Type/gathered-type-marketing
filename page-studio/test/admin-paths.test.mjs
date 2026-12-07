import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import http from "node:http";
import { once } from "node:events";
import { Readable } from "node:stream";
import { AdminPathStream, adminPaths, adminCookie, adminLocation } from "../admin-paths.mjs";
import { createStudioServer } from "../server.mjs";

test("frontend translation survives every chunk boundary and preserves Khmer and emoji", async () => {
  const source = Buffer.from('ភាសាខ្មែរ 📖 root="/ghost/"; pattern=/\\/ghost\\/api\\//; reset="/ghost#/reset"; public="/content/ghost-book.webp"; url="/ghost?next=pages";');
  const expected = Buffer.from(adminPaths(source.toString()));
  for (let size = 1; size <= 20; size++) {
    const chunks = [];
    for (let i = 0; i < source.length; i += size) chunks.push(source.subarray(i, i + size));
    const output = [];
    for await (const chunk of Readable.from(chunks).pipe(new AdminPathStream())) output.push(chunk);
    assert.deepEqual(Buffer.concat(output), expected, `chunk size ${size}`);
  }
  assert(expected.toString().includes('/content/ghost-book.webp'));
  assert(!expected.toString().includes('/ghost/'));
});
test("redirect and cookie translation retains origins and security attributes", () => {
  assert.equal(adminLocation('/ghost/#/signin?next=/pages', 'https://studio.test'), 'https://studio.test/admin/#/signin?next=/pages');
  assert.equal(adminLocation('https://elsewhere.test/ghost/', 'https://studio.test'), 'https://elsewhere.test/ghost/');
  assert.equal(adminCookie('session=value; Path=/ghost; HttpOnly; Secure; SameSite=Lax'), 'session=value; Path=/admin; HttpOnly; Secure; SameSite=Lax');
  assert.equal(adminCookie('other=value; Path=/'), 'other=value; Path=/');
});

let ghost, studio, base;
const listen = async (server) => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return `http://127.0.0.1:${server.address().port}`;
};
before(async () => {
  ghost = http.createServer(async (req, res) => {
    if (req.url.startsWith('/ghost/api/admin/pages/?') || req.url === '/ghost/api/admin/slugs/post/orchard-book/') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ pages: [], slugs: [{slug: 'orchard-book'}] }));
    }
    if (req.url === '/ghost/api/admin/pages/' && req.method === 'POST') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      res.writeHead(201, { 'Content-Type': 'application/json' });
      return res.end(Buffer.concat(chunks));
    }
    if (req.url.startsWith('/ghost/assets/')) {
      res.writeHead(200, { 'Content-Type': 'text/javascript', ETag: 'native-hash', 'Cache-Control': 'public, max-age=3600' });
      const body = 'const label="ភាសាខ្មែរ 📖"; const adminRoot="/ghost/"; const api=/\\/ghost\\/api\\//;';
      for (const byte of Buffer.from(body)) res.write(Buffer.from([byte]));
      return res.end();
    }
    if (req.url === '/ghost/settings/') {
      res.writeHead(302, { Location: 'https://studio.test/ghost/#/settings' });
      return res.end();
    }
    if (req.url === '/ghost/api/admin/session/') {
      res.writeHead(201, { 'Content-Type': 'application/json', 'Set-Cookie': 'ghost-admin-api-session=test; Path=/ghost; HttpOnly; Secure; SameSite=Lax' });
      return res.end('{"ok":true}');
    }
    if (req.url === '/ghost/api/admin/site/') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ forwarded: req.headers['x-forwarded-for'], proto: req.headers['x-forwarded-proto'], host: req.headers.host }));
    }
    if (req.url === '/ghost/api/admin/images/upload/') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ length: Buffer.concat(chunks).length, type: req.headers['content-type'] }));
    }
    if (req.url.startsWith('/ghost/')) {
      res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Security-Policy': "script-src 'self'", 'X-Frame-Options': 'sameorigin' });
      return res.end('<html><head><title>Ghost</title><link rel="shortcut icon" href="./assets/ghost.ico"><link rel="apple-touch-icon" href="./assets/ghost-touch.png"></head><body><video><source src="./assets/logo-loader-test.mp4"></video><a href="/ghost/#/pages">Pages</a></body></html>');
    }
    res.writeHead(404);res.end();
  });
  studio = createStudioServer({ origin: await listen(ghost), canonical: 'https://studio.test' });
  base = await listen(studio);
});
after(async () => {
  for (const server of [studio, ghost]) { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
});
test("legacy staff links and the slashless alias lead to /admin with queries preserved", async () => {
  for (const [path, expected, status] of [['/ghost/', '/admin/', 307], ['/ghost/pages?next=editor', '/admin/pages?next=editor', 307], ['/admin?next=pages', '/admin/?next=pages', 308]]) {
    const response = await fetch(base + path, { redirect: 'manual' });
    assert.equal(response.status, status);
    assert.equal(response.headers.get('location'), expected);
  }
});
test("the visible admin route translates HTML, assets, native redirects and session cookies", async () => {
  const html = await fetch(base + '/admin/');
  assert.equal(html.headers.get('content-security-policy'), "script-src 'self'");
  assert.equal(html.headers.get('x-frame-options'), 'sameorigin');
  const document = await html.text();
  assert(!document.includes('/ghost/'));
  assert(!document.includes('./assets/ghost'));
  assert(!document.includes('logo-loader-'));
  assert(document.includes('<title>Gathered Type Marketing</title>'));
  assert(document.includes('rel="icon" type="image/png" href="/admin/gathered-type/landing/favicon.png"'));
  assert(document.includes('rel="apple-touch-icon" href="/admin/gathered-type/landing/favicon.png"'));
  const icon = await fetch(base + '/admin/gathered-type/landing/favicon.png');
  assert.equal(icon.status, 200);
  assert.equal(icon.headers.get('content-type'), 'image/png');
  const js = await fetch(base + '/admin/assets/app.js', { headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(js.headers.get('content-encoding'), 'gzip');
  assert.equal(js.headers.get('etag'), null);
  assert.equal(await js.text(), 'const label="ភាសាខ្មែរ 📖"; const adminRoot="/admin/"; const api=/\\/admin\\/api\\//;');
  const redirect = await fetch(base + '/admin/settings/', { redirect: 'manual' });
  assert.equal(redirect.headers.get('location'), 'https://studio.test/admin/#/settings');
  const login = await fetch(base + '/admin/api/admin/session/', { method: 'POST', body: '{}' });
  assert.equal(login.status, 201);
  assert.equal(login.headers.get('set-cookie'), 'ghost-admin-api-session=test; Path=/admin; HttpOnly; Secure; SameSite=Lax');
  const helper = await (await fetch(base + '/admin/gathered-type/landing/wizard.js')).text();
  assert(helper.includes('/admin/api/admin/'));
  assert(!helper.includes('/ghost/'));
});
test("multipart uploads pass through the alias without changing their bytes or content type", async () => {
  const response = await fetch(base + '/admin/api/admin/images/upload/', { method: 'POST', headers: { 'Content-Type': 'multipart/form-data; boundary=test' }, body: Buffer.from([0, 255, 1, 254]) });
  assert.deepEqual(await response.json(), { length: 4, type: 'multipart/form-data; boundary=test' });
});
test("the internal proxy preserves valid client IPs for Ghost's authentication checks", async () => {
  const result = await (await fetch(base + '/admin/api/admin/site/', { headers: { 'X-Forwarded-For': '203.0.113.10, 198.51.100.20', 'X-Forwarded-Proto': 'http', 'X-Forwarded-Host': 'forged.test' } })).json();
  assert.deepEqual(result, { forwarded: '203.0.113.10, 198.51.100.20', proto: 'https', host: 'studio.test' });
});

test("the alternate brand reaches the admin shell and Studio's landing address", async (t) => {
  const alternate = createStudioServer({
    origin: `http://127.0.0.1:${ghost.address().port}`,
    canonical: 'https://marketing.orchard.test',
    brandName: 'Orchard & <Co>',
    brandIcon: 'https://marketing.orchard.test/content/images/icon.png',
    brandLogo: 'https://marketing.orchard.test/content/images/logo.png',
    landingDomain: 'orchard.test',
    landingPaths: false,
  });
  const alternateBase = await listen(alternate);
  t.after(() => {
    alternate.closeAllConnections();
    return new Promise((resolve) => alternate.close(resolve));
  });
  const html = await (await fetch(alternateBase + '/admin/')).text();
  assert(html.includes('<title>Orchard &amp; &lt;Co&gt;</title>'));
  assert(html.includes('href="https://marketing.orchard.test/content/images/icon.png"'));
  assert(html.indexOf('brand-config.js') < html.indexOf('editor.js'));
  const config = await (await fetch(alternateBase + '/admin/gathered-type/landing/brand-config.js')).text();
  const window = {};
  new Function('window', config)(window);
  assert.equal(window.marketingBrand.name, 'Orchard & <Co>');
  assert.equal(window.marketingBrand.landingDomain, 'orchard.test');
  const availability = await fetch(alternateBase + '/admin/gathered-type/landing/availability?name=orchard-book');
  assert.equal((await availability.json()).url, 'https://orchard-book.orchard.test/');
  const saved = await fetch(alternateBase + '/admin/api/admin/pages/', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({ pages: [{ title: 'Orchard book', slug: 'orchard-book', status: 'published' }] }),
  });
  assert.equal(saved.status, 201);
  assert.equal((await saved.json()).pages[0].canonical_url, 'https://orchard-book.orchard.test/');
});

test("a local alternate brand uses publication paths and no inherited brand assets", async (t) => {
  const local = createStudioServer({
    origin: `http://127.0.0.1:${ghost.address().port}`,
    canonical: 'http://localhost:2368',
    brandName: 'Orchard Publishing',
    landingDomain: 'orchard.example',
    landingPaths: true,
  });
  const base = await listen(local);
  t.after(() => {
    local.closeAllConnections();
    return new Promise((resolve) => local.close(resolve));
  });
  const config = await (await fetch(base + '/admin/gathered-type/landing/brand-config.js')).text();
  const window = {};
  new Function('window', config)(window);
  assert.deepEqual(window.marketingBrand, {
    name: 'Orchard Publishing', landingDomain: 'orchard.example',
    landingBase: 'http://localhost:2368', icon: '', shop: '', logo: '',
  });
  const availability = await fetch(base + '/admin/gathered-type/landing/availability?name=orchard-book');
  assert.equal((await availability.json()).url, 'http://localhost:2368/orchard-book/');
});
