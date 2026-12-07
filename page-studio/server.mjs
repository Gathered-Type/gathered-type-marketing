import http from "node:http";
import { readFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import { isIP } from "node:net";
import { nameError, isTemporaryName } from "./names.mjs";
import { createShopCatalog } from "./shop-books.mjs";
import { createSuggester } from "./ai.mjs";
import { adminPaths, AdminPathStream, adminLocation, adminCookie } from "./admin-paths.mjs";
import { campaignVariants } from "./public/campaign-variants.mjs";
import { backupsFromEnvironment } from "./backups.mjs";
import { BackupError } from "./backup-policy.mjs";

const installed = null; // Populated in the install-specific image.
const PREFIX = "/ghost/gathered-type/landing/";
const ADMIN = "/ghost/api/admin/";
const MAX_BODY = 4 * 1024 * 1024;
const HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);
const MAX_MOCKUP_BODY = 24 * 1024 * 1024;
const JS = "text/javascript; charset=utf-8";
const explicitBrandConfig = installed?.studioExplicitBrandConfig !== false;
const lookFormat = installed?.lookFormat ?? "svg";
const lookMime = lookFormat === "webp" ? "image/webp" : "image/svg+xml";
const files = {
  ...(explicitBrandConfig ? {
    "logo.png": ["image/png", "assets/gathered-type-logo.png"],
    "studio-language.mjs": [JS, "public/studio-language.mjs"],
    "studio-es.mjs": [JS, "public/studio-es.mjs"],
  } : {}),
  "favicon.png": ["image/png", "assets/gathered-type-icon.png"],
  "branding.js": [JS, "public/branding.js"],
  "dashboard.mjs": [JS, "public/dashboard.mjs"],
  "database-backups.mjs": [JS, "public/database-backups.mjs"],
  "campaigns.mjs": [JS, "public/campaigns.mjs"],
  "campaigns.css": ["text/css; charset=utf-8", "public/campaigns.css"],
  "basecoat-forms.css": ["text/css; charset=utf-8", "public/basecoat-forms.css"],
  "shop-picker.mjs": [JS, "public/shop-picker.mjs"],
  "book-media.mjs": [JS, "public/book-media.mjs"],
  "social-image.mjs": [JS, "public/social-image.mjs"],
  "editor.js": [JS, "public/editor.js"],
  "editor.css": ["text/css; charset=utf-8", "public/editor.css"],
  "wizard.js": [JS, "public/wizard.js"],
  "wizard.css": ["text/css; charset=utf-8", "public/wizard.css"],
  "look-preview.mjs": [JS, "public/look-preview.mjs"],
  "look-preview.css": ["text/css; charset=utf-8", "public/look-preview.css"],
  "book-pages.mjs": [JS, "public/book-pages.mjs"],
  "campaign-variants.mjs": [JS, "public/campaign-variants.mjs"],
  "cards.mjs": [JS, "public/cards.mjs"],
  "starters.json": ["application/json; charset=utf-8", "starters.json"],
  "library.json": ["application/json; charset=utf-8", "library.json"],
  ...Object.fromEntries(
    ["tactile", "editorial", "night", "showcase", "spotlight", "bento", "split", "launch", "author", "storybook"]
      .flatMap((look) => [look, `${look}-large`])
      .concat(Object.entries(campaignVariants).flatMap(([template, variants]) =>
        Object.keys(variants).map((id) => template.replace("custom-book-landing-", "") + "-" + id),
      ))
      .map((look) => [
        `looks/${look}.${lookFormat}`,
        [lookMime, `public/looks/${look}.${lookFormat}`],
      ]),
  ),
  ...Object.fromEntries(
    ["book", "campaign", "resource"].map((layout) => [
      `looks/${layout}.svg`,
      ["image/svg+xml", `public/looks/${layout}.svg`],
    ]),
  ),
};
// Files that reveal unpublished content need a signed-in staff session.
const PRIVATE = new Set(["starters.json", "library.json"]);

function error(res, status, message, code = "GATHERED_TYPE_SUBDOMAIN_INVALID") {
  const body = JSON.stringify({
    errors: [
      {
        message,
        context: message,
        type: status === 409 ? "ValidationError" : "BadRequestError",
        property: "slug",
        code,
      },
    ],
  });
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(body);
}
function json(res, data) {
  res.writeHead(200, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(JSON.stringify(data));
}
async function bodyOf(req, limit = MAX_BODY) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    // Past the limit, keep reading but discard, so the client receives the
    // 413 explanation instead of a reset connection.
    if (size <= limit) chunks.push(chunk);
  }
  if (size > limit) {
    const e = new Error(
      "The page is too large to save. Reduce large embedded content and try again.",
    );
    e.status = 413;
    throw e;
  }
  return Buffer.concat(chunks);
}

function brandURL(value) {
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("Brand URLs must be HTTP(S) without credentials");
  }
  return url.href;
}
const escapeHTML = (value) => value.replace(/[&<>"']/g, (char) =>
  ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"})[char]);

export function createStudioServer({
  origin = process.env.GHOST_ORIGIN || "http://ghost:2368",
  brandName = process.env.BRAND_NAME || "Gathered Type Marketing",
  canonical = process.env.PUBLIC_ORIGIN || "http://localhost:2368",
  brandIcon = process.env.BRAND_ICON_URL || "",
  brandShop = process.env.BRAND_SHOP_URL || "",
  brandLogo = process.env.BRAND_LOGO_URL || "",
  landingDomain = process.env.LANDING_DOMAIN || "publication.example",
  landingPaths = process.env.LANDING_PATHS === undefined ? (installed?.landingPaths ?? true) : process.env.LANDING_PATHS !== "false",
  mockups = process.env.MOCKUP_ORIGIN || "",
  contacts = process.env.CONTACTS_ORIGIN || "",
  contactsKey = process.env.CONTACTS_ADMIN_KEY || "",
  suggester = null,
  shopCatalog = null,
  backups = backupsFromEnvironment(),
} = {}) {
  const upstream = new URL(origin);
  const site = new URL(canonical);
  landingDomain = landingDomain.toLowerCase();
  if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(landingDomain)) {
    throw new Error("LANDING_DOMAIN must be a DNS suffix");
  }
  const defaultBrand = brandName === "Gathered Type Marketing";
  const brand = {
    name: brandName, landingDomain, landingBase: landingPaths ? site.origin : "",
    icon: brandIcon ? brandURL(brandIcon) : defaultBrand ? PREFIX + "favicon.png" : "",
    shop: brandShop ? brandURL(brandShop) : installed?.shop ?? "",
    logo: brandLogo ? brandURL(brandLogo) : defaultBrand ? (installed?.studioExplicitBrandConfig === false ? installed.emailIcon.replace(/-icon\.png$/, "-logo.png").replace(installed.publicOrigin, "") : PREFIX + "logo.png") : "",
  };
  const escapedName = escapeHTML(brand.name);
  const escapedIcon = escapeHTML(brand.icon);
  const landingURL = (slug) => landingPaths ? new URL(`/${slug}/`, site).href : `https://${slug}.${landingDomain}/`;
  const shop = shopCatalog || createShopCatalog();
  let ai = suggester;
  async function aiFor() {
    if (ai) return ai;
    let examples = [];
    try {
      examples = JSON.parse(await readFile(new URL("library.json", import.meta.url), "utf8")).books;
    } catch {}
    return (ai = createSuggester({ examples, referer: site.origin, title: `${installed?.shortName ?? brandName} new book page wizard` }));
  }
  function problem(res, status, message) {
    error(res, status, message, "GATHERED_TYPE_WIZARD");
  }
  let queue = Promise.resolve();
  function headersFor(req) {
    const connectionTokens = String(req.headers.connection || "")
      .toLowerCase()
      .split(",")
      .map((x) => x.trim());
    const headers = {};
    // Preserve the trusted proxy chain so Ghost can distinguish client IPs for
    // sign-in rate limits and device checks.
    const forwarded = String(req.headers["x-forwarded-for"] || "").split(",").map((ip) => ip.trim());
    const clientIP = forwarded.length && forwarded.every((ip) => isIP(ip)) ? forwarded.join(", ") : req.socket.remoteAddress;
    for (const [key, value] of Object.entries(req.headers))
      if (
        value !== undefined &&
        !HOP.has(key) &&
        !connectionTokens.includes(key) &&
        ![
          "host",
          "content-length",
          "accept-encoding",
          "x-forwarded-proto",
          "x-forwarded-host",
          "x-forwarded-for",
        ].includes(key)
      )
        headers[key] = value;
    return {
      ...headers,
      Host: site.host,
      "X-Forwarded-Host": site.host,
      "X-Forwarded-Proto": site.protocol.slice(0, -1),
      "X-Forwarded-For": clientIP,
      "Accept-Encoding": "identity",
    };
  }
  async function api(req, path, { sessionOnly = false } = {}) {
    const headers = headersFor(req);
    delete headers["content-type"];
    if (sessionOnly) delete headers.authorization;
    return fetch(new URL(ADMIN + path, upstream), {
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(10000),
    });
  }
  async function authenticated(req, res) {
    const r = await api(req, "pages/?limit=1&fields=id");
    await r.arrayBuffer();
    if (!r.ok) {
      error(
        res,
        r.status === 403 ? 403 : 401,
        "Sign in with permission to manage pages.",
        "GATHERED_TYPE_AUTH_REQUIRED",
      );
      return false;
    }
    return true;
  }
  async function backupPermission(req, res) {
    const forbidden = () => error(res, 403, "Sign in as the Ghost Owner or an Administrator.", "backup_forbidden");
    if (!req.headers.cookie) { forbidden(); return false; }
    let user;
    try {
      const response = await api(req, "users/me/?include=roles", { sessionOnly: true });
      if (response.ok) user = (await response.json()).users?.[0];
      else await response.arrayBuffer();
    } catch {
      error(res, 503, "Ghost could not verify the staff session.", "backup_auth_unavailable");
      return false;
    }
    if (Array.isArray(user?.roles) && user.roles.some(({ name }) => name === "Owner" || name === "Administrator"))
      return true;
    forbidden();
    return false;
  }

  async function backupRequest(req, res, url) {
    const resource = url.pathname.slice((PREFIX + "backups").length);
    const read = req.method === "GET" && resource === "";
    const settingsPage = req.method === "GET" && resource === "/settings";
    const save = req.method === "POST" && resource === "";
    const run = req.method === "POST" && resource === "/run";
    const confirm = req.method === "POST" && resource === "/confirm-shrink";
    if (!read && !settingsPage && !save && !run && !confirm) return error(res, 404, "Not found.", "NOT_FOUND");
    if (!(await backupPermission(req, res))) return;
    if (settingsPage) {
      const prefix = req.adminAlias ? adminPaths(PREFIX) : PREFIX;
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      });
      return res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Backups</title>
<link rel="stylesheet" href="${prefix}basecoat-forms.css">
<link rel="stylesheet" href="${prefix}campaigns.css">
<script type="module" src="${prefix}database-backups.mjs"></script>
</head><body><main class="plm-home" id="studio-backup-page" data-translated="${explicitBrandConfig}">
<p role="status">Loading backups…</p></main></body></html>`);
    }
    try {
      const kind = url.searchParams.get("kind") ?? "database";
      if (kind !== "database" && kind !== "files") throw new BackupError("invalid_settings");
      if (read) {
        const id = url.searchParams.get("run");
        if (id && !/^\d{8}T\d{6}Z$/.test(id)) throw new BackupError("invalid_settings");
        return json(res, await backups.status(id, kind));
      }
      let input;
      try { input = JSON.parse(await bodyOf(req, 2048)); }
      catch { throw new BackupError("invalid_settings"); }
      if (confirm) {
        if (typeof input?.id !== "string" || !/^\d{8}T\d{6}Z$/.test(input.id)) throw new BackupError("invalid_settings");
        return json(res, await backups.confirmShrink(input.id));
      }
      if (save) return json(res, await backups.save(input, kind));
      const { outcome, id } = await backups.start("manual", kind);
      return json(res, { outcome, id });
    } catch (cause) {
      const code = cause instanceof BackupError ? cause.code : "backup_failed";
      const status = code === "invalid_settings" ? 400 :
        ["content_confirmation_stale", "backup_busy"].includes(code) ? 409 : 503;
      return error(res, status, "The backup request could not be completed.", code);
    }
  }

  async function available(req, slug, id) {
    const invalid = nameError(slug);
    if (invalid) return { available: false, name: slug, message: invalid };
    const query = id ? `?id=${encodeURIComponent(id)}` : "";
    const r = await api(req, `slugs/post/${encodeURIComponent(slug)}/${query}`);
    if (!r.ok) throw new Error("Availability check failed");
    const data = await r.json();
    const suggested = data.slugs?.[0]?.slug;
    if (typeof suggested !== "string")
      throw new Error("Invalid availability response");
    const free = suggested === slug;
    return {
      available: free,
      name: slug,
      url: landingURL(slug),
      message: free
        ? "Available — this will be your page address."
        : "This name is already used by a page, post or system route. Choose a different name.",
      ...(!free && !nameError(suggested) ? { suggestion: suggested } : {}),
    };
  }
  function proxy(req, res, body, transformHTML = false) {
    return new Promise((resolve, reject) => {
      const headers = headersFor(req);
      if (body) headers["Content-Length"] = String(body.length);
      const upstreamReq = http.request(
        {
          hostname: upstream.hostname,
          port: upstream.port || 80,
          method: req.method,
          path: req.url,
          headers,
          timeout: 30000,
        },
        (upstreamRes) => {
          const out = {};
          for (const [key, value] of Object.entries(upstreamRes.headers))
            if (!HOP.has(key)) out[key] = value;
          if (req.adminAlias) {
            if (out.location) out.location = adminLocation(out.location, site.origin);
            if (out["set-cookie"]) out["set-cookie"] = out["set-cookie"].map(adminCookie);
            if (!out["content-encoding"] && /(?:javascript|text\/css)/i.test(String(out["content-type"]))) {
              delete out["content-length"];
              delete out.etag;
              const streams = [upstreamRes, new AdminPathStream()];
              if (/\bgzip\b/.test(String(req.headers["accept-encoding"]))) {
                out["content-encoding"] = "gzip";
                out.vary = out.vary ? out.vary + ", Accept-Encoding" : "Accept-Encoding";
                streams.push(createGzip());
              }
              res.writeHead(upstreamRes.statusCode || 502, out);
              pipeline(...streams, res).then(resolve, reject);
              return;
            }
          }
          if (
            !transformHTML ||
            !String(out["content-type"]).includes("text/html") ||
            out["content-encoding"]
          ) {
            res.writeHead(upstreamRes.statusCode || 502, out);
            upstreamRes.pipe(res);
            upstreamRes.on("end", resolve);
            upstreamRes.on("error", reject);
            return;
          }
          const chunks = [];
          let bytes = 0;
          upstreamRes.on("data", (chunk) => {
            bytes += chunk.length;
            if (bytes > MAX_BODY)
              upstreamRes.destroy(new Error("Admin HTML too large"));
            else chunks.push(chunk);
          });
          upstreamRes.on("error", reject);
          upstreamRes.on("end", () => {
            let html = Buffer.concat(chunks)
              .toString("utf8")
              .replace(/<title>[^<]*<\/title>/i, () => `<title>${escapedName}</title>`)
              .replace(/<video\b[^>]*>[\s\S]*?logo-loader-[\s\S]*?<\/video>/i, () => escapedIcon ? `<img src="${escapedIcon}" alt="${escapedName}" width="100" height="100" style="width:100px;height:100px">` : `<span>${escapedName}</span>`)
              .replace(/(<meta\b[^>]*name=["'](?:application-name|apple-mobile-web-app-title)["'][^>]*content=)["'][^"']*["']/gi, (_match, prefix) => `${prefix}"${escapedName}"`)
              .replace(/<link\b(?=[^>]*\brel\s*=\s*["'](?:shortcut\s+icon|icon|apple-touch-icon)["'])[^>]*>/gi, "")
              .replace("</head>", () => escapedIcon ? `<link rel="icon"${brandIcon ? "" : ' type="image/png"'} href="${escapedIcon}"><link rel="apple-touch-icon" href="${escapedIcon}"></head>` : "</head>")
              .replace(
                "</body>",
                (installed?.studioExplicitBrandConfig === false ? "" : `<script defer src="${PREFIX}brand-config.js"></script>`) +
                `<script defer src="${PREFIX}editor.js"></script><script defer src="${PREFIX}branding.js"></script></body>`,
              );
            if (req.adminAlias) html = adminPaths(html);
            delete out["content-length"];
            delete out.etag;
            out["cache-control"] = "no-store";
            out["content-length"] = String(Buffer.byteLength(html));
            res.writeHead(upstreamRes.statusCode || 502, out);
            res.end(html);
            resolve();
          });
        },
      );
      upstreamReq.on("timeout", () =>
        upstreamReq.destroy(new Error("Ghost timed out")),
      );
      upstreamReq.on("error", reject);
      req.on("aborted", () => upstreamReq.destroy());
      if (body) upstreamReq.end(body);
      else req.pipe(upstreamReq);
    });
  }
  async function savePage(req, res, url) {
    if (!(await authenticated(req, res))) return;
    const raw = await bodyOf(req);
    let data;
    try {
      data = JSON.parse(raw.toString("utf8"));
    } catch {
      return error(res, 400, "The page request was not valid JSON.");
    }
    const collection = url.pathname.includes("/pages") ? "pages" : "posts";
    if (
      !data ||
      typeof data !== "object" ||
      !Array.isArray(data[collection]) ||
      data[collection].length !== 1 ||
      !data[collection][0] ||
      typeof data[collection][0] !== "object" ||
      Array.isArray(data[collection][0]) ||
      Array.isArray(data[collection === "pages" ? "posts" : "pages"])
    )
      return error(res, 400, "Save one page or post at a time.");
    const page = data[collection][0];
    const match = url.pathname.match(/\/(?:pages|posts)\/([a-f0-9]{24})\/?$/);
    let current = null;
    if (match) {
      for (const type of [
        collection,
        collection === "posts" ? "pages" : "posts",
      ]) {
        const r = await api(
          req,
          `${type}/${match[1]}/?fields=id,type,slug,status,canonical_url`,
        );
        if (r.ok) {
          const d = await r.json();
          current = d[type]?.[0];
          if (current) break;
        } else await r.arrayBuffer();
      }
    }
    const isPage =
      collection === "pages" ||
      page.type === "page" ||
      current?.type === "page" ||
      url.searchParams.get("type") === "page";
    if (!isPage) {
      if (match && ["published", "scheduled"].includes(page.status)) {
        const response = await api(req, `posts/${match[1]}/?include=tags`);
        if (!response.ok) return problem(res, 503, "The email draft could not be checked. Try again.");
        const stored = (await response.json()).posts?.[0];
        if (stored?.tags?.some(tag => tag.name === "#gathered-type-newsletter") &&
            (!url.searchParams.get("newsletter") || (page.email_only ?? stored.email_only) !== true))
          return problem(res, 422, "Use Choose recipients, select Email only, and review the newsletter audience before confirming delivery.");
      }
      return proxy(req, res, raw);
    }
    const publish = ["published", "scheduled"].includes(
      page.status || current?.status,
    );
    let slug = Object.hasOwn(page, "slug") ? page.slug : current?.slug;
    // A new Khmer-titled draft still autosaves. It must be given a human-selected
    // English address before it can be published.
    if (!current && !publish && (!slug || /[^\x00-\x7F]/.test(slug))) {
      slug = "draft-" + randomBytes(6).toString("hex");
      page.slug = slug;
    }
    const invalid = nameError(slug);
    if (invalid) return error(res, 422, invalid);
    if (publish && isTemporaryName(slug))
      return error(
        res,
        422,
        "Set an English campaign subdomain in Page settings before publishing this draft.",
      );
    const check = await available(req, slug, current?.id);
    if (!check.available)
      return error(
        res,
        409,
        check.message + (check.suggestion ? ` Try ${check.suggestion}.` : ""),
        "GATHERED_TYPE_SUBDOMAIN_TAKEN",
      );
    const previousCanonical = current
      ? landingURL(current.slug)
      : null;
    const canonicalValue = Object.hasOwn(page, "canonical_url")
      ? page.canonical_url
      : current?.canonical_url;
    if (!canonicalValue || canonicalValue === previousCanonical)
      page.canonical_url = landingURL(slug);
    return proxy(req, res, Buffer.from(JSON.stringify(data)));
  }
  async function bulkEdit(req, res, url) {
    if (!(await authenticated(req, res))) return;
    const raw = await bodyOf(req);
    let data;
    try {
      data = JSON.parse(raw.toString("utf8"));
    } catch {
      return error(res, 400, "The page request was not valid JSON.");
    }
    if (data.bulk?.action === "publish") {
      const collection = url.pathname.includes("/pages/") ? "pages" : "posts";
      const filter = url.searchParams.get("filter");
      if (!filter) return error(res, 400, "Choose the pages to publish.");
      const response = await api(
        req,
        `${collection}/?filter=${encodeURIComponent(filter)}&limit=all&fields=id,type,slug,status&include=tags`,
      );
      if (!response.ok)
        return error(
          res,
          400,
          "The selected pages could not be checked. Publish them individually from the editor.",
        );
      const records = (await response.json())[collection] || [];
      if (records.some(post => post.tags?.some(tag => tag.name === "#gathered-type-newsletter")))
        return problem(res, 422, "Open each newsletter draft and choose its recipients before sending. Newsletters cannot be published from the list.");
      for (const page of records.filter(
        (p) => collection === "pages" || p.type === "page",
      )) {
        const invalid = nameError(page.slug);
        if (invalid || isTemporaryName(page.slug))
          return error(
            res,
            422,
            `Set an English campaign subdomain for “${page.slug}” in its Page settings before publishing.`,
          );
      }
    }
    return proxy(req, res, raw);
  }
  const server = http.createServer(async (req, res) => {
    try {
      const incoming = new URL(req.url, "http://studio.internal");
      if (incoming.pathname === "/admin") {
        res.writeHead(308, { Location: "/admin/" + incoming.search, "Cache-Control": "no-store" });
        return res.end();
      }
      if (/^\/ghost(?:\/|$)/.test(incoming.pathname) && !/^\/ghost\/(?:api|assets|gathered-type|auth-frame)(?:\/|$)/.test(incoming.pathname)) {
        res.writeHead(307, { Location: incoming.pathname.replace(/^\/ghost/, "/admin").replace(/^\/admin$/, "/admin/") + incoming.search, "Cache-Control": "no-store" });
        return res.end();
      }
      req.adminAlias = incoming.pathname.startsWith("/admin/");
      if (req.adminAlias) req.url = req.url.replace(/^\/admin\//, "/ghost/");
      const url = new URL(req.url, "http://studio.internal");
      // These browser-only helpers use staff cookies and privileged internal
      // services. Fail closed for missing/opaque origins as well as other sites.
      if (url.pathname.startsWith(PREFIX) && req.method === "POST") {
        if (req.headers.origin !== site.origin)
          return problem(res, 403, "Open this task from the admin and try again.");
        if (String(req.headers["content-type"]).split(";", 1)[0].trim().toLowerCase() !== "application/json")
          return problem(res, 415, "The request could not be read. Reload the admin and try again.");
      }
      if (
        url.pathname === PREFIX + "healthz" &&
        ["GET", "HEAD"].includes(req.method)
      )
        return json(res, { ok: true });
      if (explicitBrandConfig && url.pathname === PREFIX + "brand-config.js" && ["GET", "HEAD"].includes(req.method)) {
        const config = req.adminAlias ? {...brand, icon: brandIcon ? brand.icon : adminPaths(brand.icon)} : brand;
        res.writeHead(200, {"Content-Type": JS, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"});
        return res.end(req.method === "HEAD" ? undefined : `window.marketingBrand = Object.freeze(${JSON.stringify(config)});`);
      }
      if (url.pathname === PREFIX + "backups" || url.pathname.startsWith(PREFIX + "backups/"))
        return await backupRequest(req, res, url);
      const filename = url.pathname.slice(PREFIX.length);
      const file = Object.hasOwn(files, filename) ? files[filename] : null;
      if (
        url.pathname.startsWith(PREFIX) &&
        file &&
        ["GET", "HEAD"].includes(req.method)
      ) {
        if (PRIVATE.has(filename) && !(await authenticated(req, res))) return;
        let content = await readFile(new URL(file[1], import.meta.url));
        if (req.adminAlias && /(?:javascript|text\/css)/i.test(file[0])) content = Buffer.from(adminPaths(content.toString("utf8")));
        res.writeHead(200, {
          "Content-Type": file[0],
          "Content-Length": content.length,
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        });
        return res.end(req.method === "HEAD" ? undefined : content);
      }
      // New-book wizard: mockups from a flat cover, and AI-drafted Khmer text.
      if (url.pathname.startsWith(PREFIX + "campaigns/")) {
        const resource = url.pathname.slice((PREFIX + "campaigns/").length);
        if (!["events", "contests", "registrations", "entries"].includes(resource) ||
            !["GET", "POST"].includes(req.method) ||
            (req.method === "POST" && !["events", "contests"].includes(resource)))
          return problem(res, 404, "Not found.");
        if (!(await authenticated(req, res))) return;
        // Entries contain personal details. Native member permissions still apply.
        if (["registrations", "entries"].includes(resource)) {
          const permission = await api(req, "members/?limit=1&fields=id");
          await permission.arrayBuffer();
          if (!permission.ok) return problem(res, 403, "Permission to view contacts is required.");
        }
        if (!contacts || !contactsKey) return problem(res, 503, "Event and contest signups are not connected yet.");
        const query = new URLSearchParams();
        for (const key of ["after", "event"]) if (url.searchParams.has(key)) query.set(key, url.searchParams.get(key));
        const response = await fetch(new URL(`/admin/${resource}?${query}`, contacts), {
          method: req.method,
          headers: { Authorization: `Bearer ${contactsKey}`, "Content-Type": "application/json" },
          body: req.method === "POST" ? await bodyOf(req, 16384) : undefined,
          signal: AbortSignal.timeout(15000),
        });
        const data = await response.json();
        if (!response.ok) return problem(res, response.status, data.error || "Signups could not be saved. Try again.");
        return json(res, data);
      }
      if (url.pathname === PREFIX + "shop-books" && req.method === "GET") {
        if (!(await authenticated(req, res))) return;
        try {
          const result = await shop.get(url.searchParams);
          if (!result.image) return json(res, result.data);
          res.writeHead(200, {"Content-Type":"image/jpeg", "Cache-Control":"no-store", "X-Content-Type-Options":"nosniff"});
          return res.end(result.body);
        } catch (cause) { return problem(res, cause.status || 503, cause.message); }
      }
      if (url.pathname === PREFIX + "wizard/status" && req.method === "GET") {
        if (!(await authenticated(req, res))) return;
        const helper = await aiFor();
        return json(res, { mockups: Boolean(mockups), ai: helper.enabled, model: helper.model, shop: shop.enabled });
      }
      if (url.pathname === PREFIX + "mockups" && req.method === "POST") {
        if (!(await authenticated(req, res))) return;
        if (!mockups) return problem(res, 503, "The mockup service is not set up. Continue with the flat cover.");
        let raw;
        try {
          raw = await bodyOf(req, MAX_MOCKUP_BODY);
        } catch {
          return problem(res, 413, "The cover file is too large. Use an image under 15 MB.");
        }
        let rendered;
        try {
          rendered = await fetch(new URL("/render", mockups), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: raw,
            signal: AbortSignal.timeout(150000),
          });
        } catch {
          return problem(res, 503, "The mockup service is not responding. Continue with the flat cover, or try again in a minute.");
        }
        const data = await rendered.json().catch(() => ({}));
        if (!rendered.ok) return problem(res, rendered.status === 400 ? 400 : 503, data.error || "The mockups could not be made.");
        return json(res, data);
      }
      if (url.pathname === PREFIX + "suggest" && req.method === "POST") {
        if (!(await authenticated(req, res))) return;
        let input;
        try {
          input = JSON.parse((await bodyOf(req, 64 * 1024)).toString("utf8"));
        } catch {
          return problem(res, 400, "Send the book details as JSON.");
        }
        try {
          return json(res, await (await aiFor()).suggest(input));
        } catch (cause) {
          return problem(res, cause.status || 502, cause.status ? cause.message : "AI drafting failed. Please try again, or write the text yourself.");
        }
      }
      if (url.pathname === PREFIX + "availability" && req.method === "GET") {
        if (!(await authenticated(req, res))) return;
        const id = url.searchParams.get("id") || "";
        if (id && !/^[a-f0-9]{24}$/.test(id))
          return error(res, 400, "Invalid page identifier.");
        return json(
          res,
          await available(req, url.searchParams.get("name") || "", id),
        );
      }
      if (url.pathname === "/ghost/" && ["GET", "HEAD"].includes(req.method))
        return await proxy(req, res, undefined, true);
      if (
        /^\/ghost\/api\/admin\/(?:pages|posts)(?:\/[a-f0-9]{24})?\/?$/.test(
          url.pathname,
        )
      ) {
        if (["POST", "PUT"].includes(req.method)) {
          if (req.headers.origin && req.headers.origin !== site.origin)
            return error(
              res,
              403,
              "Save pages from the admin.",
              "GATHERED_TYPE_ORIGIN_REQUIRED",
            );
          if (
            !String(req.headers["content-type"])
              .toLowerCase()
              .startsWith("application/json")
          )
            return error(res, 415, "Save the page as JSON.");
          const previous = queue;
          let release;
          queue = new Promise((resolve) => {
            release = resolve;
          });
          await previous;
          try {
            return await savePage(req, res, url);
          } finally {
            release();
          }
        }
        return await proxy(req, res);
      }
      if (
        /^\/ghost\/api\/admin\/(?:pages|posts)\/bulk\/?$/.test(url.pathname) &&
        req.method === "PUT"
      ) {
        if (req.headers.origin && req.headers.origin !== site.origin)
          return error(
            res,
            403,
            "Save pages from the admin.",
            "GATHERED_TYPE_ORIGIN_REQUIRED",
          );
        const previous = queue;
        let release;
        queue = new Promise((resolve) => {
          release = resolve;
        });
        await previous;
        try {
          return await bulkEdit(req, res, url);
        } finally {
          release();
        }
      }
      if (
        url.pathname.startsWith(ADMIN + "pages/") ||
        url.pathname.startsWith(ADMIN + "posts/")
      )
        return await proxy(req, res);
      if (url.pathname.startsWith(PREFIX)) return error(res, 404, "Not found.", "NOT_FOUND");
      if (req.adminAlias || url.pathname.startsWith(ADMIN) || url.pathname.startsWith("/ghost/api/content/") || url.pathname.startsWith("/ghost/assets/"))
        return await proxy(req, res);
      error(res, 404, "Not found.", "NOT_FOUND");
    } catch (cause) {
      if (!res.headersSent)
        error(
          res,
          cause.status || 502,
          cause.status
            ? cause.message
            : "The server could not be reached. Your page has not been confirmed saved. Please try again.",
          "GATHERED_TYPE_UPSTREAM_UNAVAILABLE",
        );
      else res.destroy();
    }
  });
  server.headersTimeout = 15000;
  server.requestTimeout = 30000;
  server.once("listening", () => {
    const stop = backups.schedule();
    server.once("close", stop);
  });
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let create = createStudioServer;
  const { existsSync, mkdtempSync, rmSync, symlinkSync } = await import("node:fs");
  if (!existsSync(new URL("installation.json", import.meta.url))) {
    const { execFileSync } = await import("node:child_process");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { pathToFileURL } = await import("node:url");
    const output = mkdtempSync(join(tmpdir(), "marketing-studio-"));
    const cleanup = () => rmSync(output, { recursive: true, force: true });
    process.once("exit", cleanup);
    for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => process.exit());
    const script = fileURLToPath(new URL("../scripts/build-service-files.mjs", import.meta.url));
    execFileSync(process.execPath, [script, "page-studio", output]);
    const dependencies = fileURLToPath(new URL("../node_modules", import.meta.url));
    symlinkSync(dependencies, join(output, "node_modules"), "dir");
    ({ createStudioServer: create } = await import(pathToFileURL(join(output, "server.mjs"))));
  }
  create().listen(Number(process.env.PORT || 8082), "0.0.0.0");
}
