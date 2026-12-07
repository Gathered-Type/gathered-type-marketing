// Keep infrastructure names out of the campaign namespace.
const installationReservedNames = [];
export const RESERVED_NAMES = new Set([
  "www",
  "marketing",
  "mail",
  "smtp",
  "api",
  "cdn",
  "assets",
  "ghost",
  "admin",
  "content",
  "members",
  "member",
  "account",
  "accounts",
  "login",
  "logout",
  "signup",
  "subscribe",
  "unsubscribe",
  "tag",
  "author",
  "rss",
  "sitemap",
  "robots",
  "healthz",
  "status",
  "support",
  "help",
  "shop",
  "store",
  "webmail",
  "autodiscover",
  "autoconfig",
  "ftp",
  "ns1",
  "ns2",
  "_gathered-type",
  ...installationReservedNames,
]);
export function nameError(name) {
  if (
    typeof name !== "string" ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) ||
    name.length > 63 ||
    name.startsWith("xn--")
  )
    return "Use an English subdomain: lowercase letters a–z, numbers and single hyphens, up to 63 characters.";
  if (RESERVED_NAMES.has(name))
    return "This name is reserved for Gathered Type services. Choose another subdomain.";
  return null;
}
export const isTemporaryName = (name) =>
  /^draft-[a-f0-9]{12}$/.test(name) || /^untitled(?:-\d+)?$/.test(name);
