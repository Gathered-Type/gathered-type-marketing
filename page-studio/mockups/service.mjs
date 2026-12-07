// Mockup service for the new-book wizard. Internal only: the page studio
// companion forwards signed-in staff requests here. The renderer builds
// each scene from the supplied front cover, one job at a time.
//
//   POST /render  {cover: data URL, spine?: data URL, title, author,
//                  audio: "km" | "en" | null, paperback: boolean}
//   -> {cover, aspect, palette, stock, spine, scenes: {name: {data, width, height}}}
import http from "node:http";
import { mockupScenes, physicalBook, thicknessRatio } from "./physical.mjs";
import fs from "node:fs";
import path from "node:path";
// The container installs playwright-core; local runs use the repo's Playwright.
const { chromium } = await import("playwright-core").catch(() => import("@playwright/test"));

const ROOT = process.env.MOCKUP_ROOT || path.resolve(new URL("../..", import.meta.url).pathname);
const PORT = Number(process.env.PORT || 8083);
const MAX_BODY = 24 * 1024 * 1024;
const IDLE_MS = 120000;
const TYPES = { ".css": "text/css", ".woff2": "font/woff2", ".html": "text/html", ".png": "image/png", ".js":"text/javascript", ".json":"application/json", ".webp":"image/webp" };
const ALLOWED = [/^\/page-studio\/mockups\/(stage\.html|materials\.js|materials\/(manifest\.json|hardcover\.webp|cloth\.webp|paperback\.webp))$/, /^\/typography\/assets\/[\w.-]+\.(css|woff2)$/];
const IMAGE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;

class Invalid extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

// Static files the stage needs (its HTML and the self-hosted Khmer fonts).
const assets = http.createServer((req, res) => {
  const name = decodeURIComponent(new URL(req.url, "http://x").pathname);
  if (!ALLOWED.some((re) => re.test(name))) return res.writeHead(404).end();
  const file = path.join(ROOT, name);
  if (!file.startsWith(ROOT) || !fs.existsSync(file)) return res.writeHead(404).end();
  res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});
await new Promise((resolve) => assets.listen(0, "127.0.0.1", resolve));
// Importing validation helpers in unit tests must not keep Node alive.
assets.unref();
const stageURL = new URL(`http://127.0.0.1:${assets.address().port}/page-studio/mockups/stage.html`);
if (process.env.MOCKUP_MATERIALS === 'procedural') stageURL.searchParams.set('materials', 'procedural');

let browser = null, idle = null, queue = Promise.resolve();
async function stage() {
  clearTimeout(idle);
  if (!browser?.isConnected()) {
    browser = await chromium.launch({ args: ["--disable-dev-shm-usage"] });
    // If Chrome exits (crash, out of memory), start a fresh one next time.
    browser.on("disconnected", () => { browser = null; });
  }
  const page = await browser.newPage({ deviceScaleFactor: 2 });
  await page.goto(stageURL.href);
  await page.evaluate(() => document.fonts.ready);
  return page;
}
function release(page) {
  page.close().catch(() => {});
  // Free the browser's memory when the wizard is not in use.
  idle = setTimeout(() => {
    browser?.close().catch(() => {});
    browser = null;
  }, IDLE_MS);
}

export function validate(input) {
  if (!input || typeof input !== "object") throw new Invalid("Send the cover as JSON.");
  if (typeof input.cover !== "string" || !IMAGE.test(input.cover))
    throw new Invalid("Upload the front cover as a JPG, PNG or WebP image.");
  if (input.spine != null && (typeof input.spine !== "string" || !IMAGE.test(input.spine)))
    throw new Invalid("Upload the spine as a JPG, PNG or WebP image, or leave it out.");
  const text = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
  let physical;
  try { physical = physicalBook({binding:input.binding, pageCount:input.pageCount ?? null}); }
  catch (error) { throw new Invalid(error.message); }
  return {
    ...physical,
    cover: input.cover,
    spine: input.spine || null,
    title: text(input.title, 200),
    author: text(input.author, 200),
    audio: ["km", "en"].includes(input.audio) ? input.audio : null,
    paperback: input.paperback !== false,
  };
}

export async function render(input) {
  const job = validate(input);
  const run = async () => {
    const page = await stage();
    try {
      const art = await page.evaluate((src) => window.prepareCover(src), job.cover);
      if (art.aspect > 1.05)
        throw new Invalid("This image is wider than it is tall. Upload the front cover only, not a spread or a photo.");
      if (art.size[1] < 800)
        throw new Invalid(`This cover is only ${art.size[1]}px tall, so the mockups would look blurry. Upload a larger file: at least 800px tall, ideally 1500px or more.`);
      const spineRatio = job.spine
        ? await page.evaluate(async (src) => { const i = new Image(); i.src = src; await i.decode(); return i.width / i.height; }, job.spine)
        : null;
      const scenes = {};
      for (const [scene, name] of mockupScenes(job.paperback)) {
        await page.evaluate((o) => window.renderScene(o), {
          scene,
          binding: job.binding,
          thickness: thicknessRatio({...job, spineRatio}),
          cover: art.cover,
          aspect: art.aspect,
          stock: art.stock,
          spineColor: art.spine,
          spineArt: job.spine,
          spineRatio,
          accent: art.palette.accent,
          title: job.title,
          author: job.author,
          label: job.audio === "en" ? "សៀវភៅជាសំឡេង · English" : "សៀវភៅជាសំឡេង",
        });
        await page.evaluate(() => document.fonts.ready);
        const png = await page.locator("#stage").screenshot({ omitBackground: true });
        const data = await page.evaluate((b64) => window.toWebP(`data:image/png;base64,${b64}`), png.toString("base64"));
        const size = await page.evaluate(async (src) => { const i = new Image(); i.src = src; await i.decode(); return [i.width, i.height]; }, data);
        scenes[name] = { data, width: size[0], height: size[1] };
      }
      return { binding:job.binding, pageCount:job.pageCount, thickness:thicknessRatio({...job, spineRatio}), cover: art.cover, aspect: art.aspect, size: art.size, palette: art.palette, stock: art.stock, spine: art.spine, scenes };
    } finally {
      release(page);
    }
  };
  // One render at a time keeps memory predictable.
  const result = queue.then(run, run);
  queue = result.catch(() => {});
  return result;
}

async function body(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Invalid("The images are too large. Use a cover under 15 MB.", 413);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new Invalid("Send the cover as JSON.");
  }
}

export const server = http.createServer(async (req, res) => {
  const send = (status, data) => {
    const text = JSON.stringify(data);
    res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "content-length": Buffer.byteLength(text) });
    res.end(text);
  };
  try {
    const { pathname } = new URL(req.url, "http://x");
    if (pathname === "/healthz" && req.method === "GET") return send(200, { ok: true });
    if (pathname === "/render" && req.method === "POST") return send(200, await render(await body(req)));
    send(404, { error: "Not found." });
  } catch (error) {
    // Never log submitted images.
    send(error.status || 500, { error: error.status ? error.message : "The mockups could not be made. Please try again." });
    if (!error.status) console.error("render failed:", error.message);
  }
});

if (process.argv[1] === new URL(import.meta.url).pathname) {
  server.listen(PORT, "0.0.0.0", () => console.log(`mockups on :${PORT}`));
}
