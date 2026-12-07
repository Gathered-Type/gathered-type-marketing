import assert from "node:assert/strict";
import { test, before, after, beforeEach } from "node:test";
import http from "node:http";
import { once } from "node:events";
import { createStudioServer } from "../server.mjs";
import { nameError, RESERVED_NAMES } from "../names.mjs";

const records = new Map();
let ghost,
  studio,
  base,
  ghostBase,
  writes = [];
const headers = {
  Cookie: "test-session=staff",
  "Content-Type": "application/json",
};
const pageID = "a".repeat(24);
async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `http://127.0.0.1:${server.address().port}`;
}
function send(res, status, data, extra = {}) {
  res.writeHead(status, { "Content-Type": "application/json", ...extra });
  res.end(JSON.stringify(data));
}
before(async () => {
  ghost = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://ghost.test");
    if (url.pathname === "/ghost/") {
      res.writeHead(200, {
        "Content-Type": "text/html",
        "Set-Cookie": "session=kept; HttpOnly",
        "Content-Security-Policy": "script-src 'self'",
      });
      return res.end("<html><body>Ghost admin</body></html>");
    }
    if (url.pathname.startsWith("/ghost/api/content/")) {
      if (url.searchParams.get("key") !== "public-key") return send(res, 401, { errors: [{ message: "Invalid content key" }] });
      return send(res, 200, { path: url.pathname, query: url.search, settings: { title: "Gathered Type Marketing" } });
    }
    if (req.headers.cookie !== "test-session=staff")
      return send(res, 401, { errors: [{ message: "Not authenticated" }] });
    if (url.pathname.includes("/slugs/post/")) {
      const slug = url.pathname.split("/")[6];
      let candidate = slug,
        n = 2;
      while (
        [...records.values()].some(
          (p) => p.slug === candidate && p.id !== url.searchParams.get("id"),
        )
      )
        candidate = `${slug}-${n++}`;
      return send(res, 200, { slugs: [{ slug: candidate }] });
    }
    const collection = url.pathname.includes("/pages/") ? "pages" : "posts";
    if (req.method === "GET") {
      const id = url.pathname.match(/([a-f0-9]{24})\/$/)?.[1];
      if (id) {
        const p = records.get(id);
        return send(res, p ? 200 : 404, { [collection]: p ? [p] : [] });
      }
      return send(res, 200, { [collection]: [...records.values()] });
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const data = JSON.parse(Buffer.concat(chunks).toString());
    writes.push(data);
    const p = data[collection][0],
      id =
        url.pathname.match(/([a-f0-9]{24})\/$/)?.[1] ||
        String(records.size + 1).padStart(24, "0");
    const saved = {
      ...records.get(id),
      ...p,
      id,
      type: p.type || (collection === "pages" ? "page" : "post"),
    };
    records.set(id, saved);
    send(res, req.method === "POST" ? 201 : 200, { [collection]: [saved] });
  });
  ghostBase = await listen(ghost);
  studio = createStudioServer({
    origin: ghostBase,
    canonical: "https://publication.example",
  });
  base = await listen(studio);
});
after(async () => {
  await Promise.all([
    new Promise((r) => studio.close(r)),
    new Promise((r) => ghost.close(r)),
  ]);
});
beforeEach(() => {
  records.clear();
  writes = [];
  records.set(pageID, {
    id: pageID,
    type: "page",
    slug: "sample-book",
    status: "published",
  });
});

test('public signup content API passes through without a staff cookie and keeps native key checks', async () => {
  for (const resource of ['settings', 'tiers', 'newsletters']) {
    const response = await fetch(`${base}/ghost/api/content/${resource}/?key=public-key&limit=100`);
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.path, `/ghost/api/content/${resource}/`);
    assert.equal(data.query, '?key=public-key&limit=100');
  }
  assert.equal((await fetch(base + '/ghost/api/content/settings/')).status, 401);
  assert.equal((await fetch(base + '/admin/api/admin/pages/')).status, 401);
  assert.equal(writes.length, 0);
});

test('guided newsletter drafts require email-only delivery with an explicit newsletter', async () => {
  records.set(pageID, {id:pageID,type:'post',slug:'newsletter-test',status:'draft',email_only:true,tags:[{name:'#gathered-type-newsletter'}]});
  const path=base+'/admin/api/admin/posts/'+pageID+'/';
  const send=(suffix,post)=>fetch(path+suffix,{method:'PUT',headers:{...headers,Origin:'https://publication.example'},body:JSON.stringify({posts:[post]})});
  assert.equal((await send('',{status:'published'})).status,422);
  assert.equal((await send('?newsletter=default-newsletter',{status:'published',email_only:false})).status,422);
  assert.equal(writes.length,0);
  assert.equal((await send('?newsletter=default-newsletter',{status:'published',email_only:true})).status,200);
});
const save = (collection, doc, id = "") =>
  fetch(`${base}/ghost/api/admin/${collection}/${id ? id + "/" : ""}`, {
    method: id ? "PUT" : "POST",
    headers,
    body: JSON.stringify({ [collection]: [doc] }),
  });

test("only English DNS labels are accepted; infrastructure and encoded international names are reserved", () => {
  for (const name of [
    "",
    "ខ្មែរ",
    "xn--test",
    "English",
    "two--words",
    "-start",
    "end-",
    "a.b",
    "with space",
    "a".repeat(64),
    ...RESERVED_NAMES,
  ])
    assert.ok(nameError(name), name);
  for (const name of ["book", "new-book", "book-2027", "a".repeat(63)])
    assert.equal(nameError(name), null);
});
test("availability requires Ghost authentication and accounts for drafts and self edits", async () => {
  const denied = await fetch(
    base + "/ghost/gathered-type/landing/availability?name=sample-book",
  );
  assert.equal(denied.status, 401);
  assert.doesNotMatch(await denied.text(), /already used|suggestion/);
  records.set("b".repeat(24), {
    id: "b".repeat(24),
    slug: "new-book",
    type: "page",
    status: "draft",
  });
  const taken = await (
    await fetch(base + "/ghost/gathered-type/landing/availability?name=new-book", {
      headers,
    })
  ).json();
  assert.equal(taken.available, false);
  assert.equal(taken.suggestion, "new-book-2");
  const own = await (
    await fetch(
      base + `/ghost/gathered-type/landing/availability?name=sample-book&id=${pageID}`,
      { headers },
    )
  ).json();
  assert.equal(own.available, true);
});
test("English-name validation applies to both page API shapes and existing pages edited through posts", async () => {
  for (const collection of ["pages", "posts"]) {
    const response = await save(collection, {
      type: "page",
      slug: "ខ្មែរ",
      status: "published",
    });
    assert.equal(response.status, 422);
  }
  assert.equal((await save("posts", { slug: "ខ្មែរ" }, pageID)).status, 422);
  assert.equal(writes.length, 0);
});
test("a new Khmer draft autosaves with a temporary English name but needs a chosen name to publish", async () => {
  const response = await save("posts", {
    type: "page",
    title: "សៀវភៅថ្មី",
    slug: "សៀវភៅថ្មី",
    status: "draft",
  });
  assert.equal(response.status, 201);
  const page = (await response.json()).posts[0];
  assert.match(page.slug, /^draft-[a-f0-9]{12}$/);
  assert.equal(
    (await save("posts", { status: "published" }, page.id)).status,
    422,
  );
  assert.equal(
    (
      await save(
        "posts",
        { slug: "new-khmer-book", status: "published" },
        page.id,
      )
    ).status,
    200,
  );
});
test("collisions are rejected rather than silently receiving a numbered subdomain, even for concurrent creates", async () => {
  const responses = await Promise.all([
    save("pages", { slug: "new-book", status: "draft" }),
    save("pages", { slug: "new-book", status: "draft" }),
  ]);
  assert.deepEqual(responses.map((r) => r.status).sort(), [201, 409]);
  assert.equal(writes.length, 1);
});
test("ordinary posts retain Khmer slugs; cross-origin and multi-document writes are refused", async () => {
  assert.equal(
    (await save("posts", { type: "post", slug: "ខ្មែរ", status: "published" }))
      .status,
    201,
  );
  const foreign = await fetch(base + "/ghost/api/admin/pages/", {
    method: "POST",
    headers: { ...headers, Origin: "https://other.example" },
    body: JSON.stringify({ pages: [{ slug: "safe" }] }),
  });
  assert.equal(foreign.status, 403);
  const multi = await fetch(base + "/ghost/api/admin/pages/", {
    method: "POST",
    headers,
    body: JSON.stringify({ pages: [{ slug: "safe" }, { slug: "ខ្មែរ" }] }),
  });
  assert.equal(multi.status, 400);
});
test("admin enhancement preserves Ghost security headers and cookies, and exposes no credentials", async () => {
  const response = await fetch(base + "/admin/");
  const html = await response.text();
  assert.match(html, /admin\/gathered-type\/landing\/editor.js/);
  assert.equal((html.match(/editor.js/g) || []).length, 1);
  assert.equal(
    response.headers.get("content-security-policy"),
    "script-src 'self'",
  );
  assert.equal(response.headers.get("set-cookie"), "session=kept; HttpOnly");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.doesNotMatch(html, /admin[_-]?key|secret|Bearer/);
  assert.equal(
    (
      await fetch(base + "/ghost/gathered-type/landing/availability?name=marketing", {
        headers,
      })
    ).status,
    200,
  );
  assert.equal(
    (await fetch(base + "/admin/gathered-type/landing/%2e%2e%2f%2e%2e%2fetc/passwd")).status,
    404,
  );
});
test("the admin alias retains page validation, CSRF checks and duplicate protection", async () => {
  for (const collection of ["pages", "posts"]) {
    const invalid = await fetch(`${base}/admin/api/admin/${collection}/`, {
      method: "POST", headers, body: JSON.stringify({ [collection]: [{ type: "page", slug: "ខ្មែរ", status: "published" }] }),
    });
    assert.equal(invalid.status, 422);
    const foreign = await fetch(`${base}/admin/api/admin/${collection}/`, {
      method: "POST", headers: { ...headers, Origin: "https://other.test" }, body: JSON.stringify({ [collection]: [{ type: "page", slug: "new-page" }] }),
    });
    assert.equal(foreign.status, 403);
  }
  const duplicate = await fetch(base + "/admin/api/admin/pages/", {
    method: "POST", headers, body: JSON.stringify({ pages: [{ slug: "sample-book" }] }),
  });
  assert.equal(duplicate.status, 409);
  assert.equal(writes.length, 0);
});
test("the staff preview viewer and images are served with the correct types", async () => {
  for (const [file, type] of [
    ["look-preview.mjs", "text/javascript"],
    ["look-preview.css", "text/css"],
    ...["book", "campaign", "resource"].map((key) => [`looks/${key}.svg`, "image/svg+xml"]),
    ...["showcase", "spotlight", "bento", "split", "tactile", "editorial", "night", "launch", "author", "storybook"].flatMap((key) => [[`looks/${key}.svg`, "image/svg+xml"], [`looks/${key}-large.svg`, "image/svg+xml"]]),
  ]) {
    const response = await fetch(`${base}/ghost/gathered-type/landing/${file}`);
    assert.equal(response.status, 200, file);
    assert.ok(response.headers.get("content-type").startsWith(type), file);
    assert.ok((await response.arrayBuffer()).byteLength > 0, file);
  }
});
test("alternate URL spellings and ambiguous payloads cannot bypass page validation", async () => {
  for (const endpoint of ["pages", "posts"]) {
    const response = await fetch(`${base}/ghost/api/admin/${endpoint}`, {
      method: "POST", headers,
      body: JSON.stringify({[endpoint]: [{type: "page", slug: "ខ្មែរ", status: "published"}]}),
    });
    assert.equal(response.status, 422);
    for (const body of [{[endpoint]: [null]}, {[endpoint]: [[]]}, {pages: [{slug: "safe"}], posts: [{slug: "ខ្មែរ"}]}]) {
      const malformed = await fetch(`${base}/ghost/api/admin/${endpoint}/`, {
        method: "POST", headers, body: JSON.stringify(body),
      });
      assert.equal(malformed.status, 400);
    }
  }
  assert.equal(writes.length, 0);
});
test("bulk publishing cannot publish temporary or non-English page subdomains", async () => {
  for (const slug of ["draft-123456789abc", "ខ្មែរ"]) {
    records.set(pageID, {id: pageID, type: "page", slug, status: "draft"});
    for (const collection of ["pages", "posts"]) {
      const response = await fetch(`${base}/ghost/api/admin/${collection}/bulk/?filter=id:${pageID}`, {
        method: "PUT", headers, body: JSON.stringify({bulk: {action: "publish"}}),
      });
      assert.equal(response.status, 422);
    }
  }
  assert.equal(writes.length, 0);
});


test("bulk publishing cannot bypass the newsletter recipient review", async () => {
  records.set(pageID, {id:pageID,type:"post",slug:"newsletter-test",status:"draft",email_only:true,tags:[{name:"#gathered-type-newsletter"}]});
  for (const prefix of ["/ghost/", "/admin/"]) {
    const response = await fetch(`${base}${prefix}api/admin/posts/bulk/?filter=id:${pageID}`, {
      method:"PUT", headers, body:JSON.stringify({bulk:{action:"publish"}}),
    });
    assert.equal(response.status,422);
    assert.match((await response.json()).errors[0].message,/recipients/);
  }
  assert.equal(writes.length,0);
});
