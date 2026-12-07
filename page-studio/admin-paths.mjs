import { Transform } from "node:stream";

// Ghost's frontend embeds these paths in strings and regular expressions.
// Translate only staff paths; public site/content URLs are left intact.
const paths = ["/ghost/", "\\/ghost\\/", "/ghost?", "/ghost#", '/ghost"', "/ghost'", "/ghost`"];
export const adminPaths = (text) => paths.reduce((value, path) => value.replaceAll(path, path.replace("ghost", "admin")), text);
const overlap = Math.max(...paths.map((path) => path.length)) - 1;

// Rewriting through Latin-1 preserves every byte of UTF-8, including Khmer,
// while bounding memory even for large editor bundles and split path tokens.
export class AdminPathStream extends Transform {
  #pending = Buffer.alloc(0);
  _transform(chunk, encoding, done) {
    const buffer = Buffer.concat([this.#pending, chunk]);
    let cut = Math.max(0, buffer.length - overlap);
    for (const path of paths) {
      const index = buffer.lastIndexOf(path, cut - 1);
      if (index >= 0 && index < cut && index + path.length > cut) cut = index;
    }
    this.push(Buffer.from(adminPaths(buffer.subarray(0, cut).toString("latin1")), "latin1"));
    this.#pending = buffer.subarray(cut);
    done();
  }
  _flush(done) {
    this.push(Buffer.from(adminPaths(this.#pending.toString("latin1")), "latin1"));
    done();
  }
}

export function adminLocation(location, origin) {
  const url = new URL(location, origin);
  if (url.origin !== origin || !/^\/ghost(?:\/|$)/.test(url.pathname)) return location;
  url.pathname = url.pathname.replace(/^\/ghost/, "/admin");
  return url.href;
}

export const adminCookie = (cookie) => cookie.replace(/(;\s*Path=)\/ghost(?=\/|;|$)/gi, "$1/admin");
