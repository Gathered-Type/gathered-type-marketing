// Render actual installed templates with synthetic data. No mailer or transport
// is created, so this check cannot send verification emails or newsletters.
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const root = process.argv[2] || "/var/lib/ghost/current";
const directory = path.join(root, "core/server/lib/mail/templates");
const Generator = require(path.join(root, "core/server/lib/mail/email-content-generator"));
const { namespace } = require("./installation.json");
const manifest = JSON.parse(fs.readFileSync(path.join(root, namespace + "-branding.json")));
const title = process.env.BRANDING_TEST_TITLE || manifest.product;
const siteUrl = "https://publication.example.test/";
const token = "SYNTHETIC-reset-token-123";
const reset = siteUrl + "ghost/#/reset/" + token;

(async () => {
  for (const patch of manifest.patches) if (patch.file.endsWith(".js")) new vm.Script(fs.readFileSync(path.join(root, patch.file), "utf8"), { filename: patch.file });
  const generator = new Generator({ getSiteTitle: () => title, getSiteUrl: () => siteUrl, templatesDir: directory });
  const rendered = [];
  for (const name of fs.readdirSync(directory).filter((name) => name.endsWith(".html"))) {
    const source = fs.readFileSync(path.join(directory, name), "utf8");
    const data = {};
    for (const [, variable] of source.matchAll(/{{\s*(\w+)\s*}}/g)) data[variable] = /url|link/i.test(variable) ? reset : "Test value";
    Object.assign(data, { blogName: title, invitedByName: "Test editor", email: "staff@example.test", ownerEmail: "staff@example.test" });
    const result = await generator.getContent({ template: name.slice(0, -5), data });
    assert(!/\bGhost\b|static\.ghost\.org|https?:\/\/ghost\.org/.test(result.html), name + ": engine branding remains");
    if (source.includes("{{productName}}")) assert(result.html.includes(title.replace(/&/g, "&amp;")), name + ": configured title missing");
    if (result.html.includes(token)) {
      assert(result.html.includes(siteUrl + "admin/#/reset/" + token), name + ": reset/invite URL not translated");
      assert(!result.html.includes(siteUrl + "ghost/"));
    }
    rendered.push(name);
  }
  const sessionPath = "core/server/auth/session/session-service.js";
  const session = fs.readFileSync(path.join(root, sessionPath), "utf8");
  const patchedSubject = '${token} is your ${siteTitle || ' + JSON.stringify(manifest.product) + '} sign-in verification code';
  const original = session.replace(patchedSubject, () => '${token} is your Ghost sign in verification code');
  assert.equal(createHash("sha256").update(original).digest("hex"), manifest.patches.find((p) => p.file === sessionPath).before, "Verification logic changed beyond its subject text");
  const expression = "`" + patchedSubject + "`";
  const subject = new Function("token", "siteTitle", "return " + expression)("123456", title);
  assert.equal(new Function("token", "siteTitle", "return " + expression)("123456", ""), `123456 is your ${manifest.product} sign-in verification code`);
  assert.equal(subject, `123456 is your ${title} sign-in verification code`);
  const signin = require(path.join(root, "core/server/auth/session/emails/signin"));
  const html = signin({ t: (text, values = {}) => text.replace(/{(\w+)}/g, (_, key) => values[key] || ""), siteTitle: title, email: "staff@example.test", siteDomain: "publication.example.test", siteUrl, siteLogo: siteUrl + "logo.png", token: "123456", deviceDetails: { device: "Test browser", location: "Test location", time: "Test time" }, is2FARequired: true });
  assert(html.includes("123456") && html.includes(title));
  assert(!/\bGhost\b/.test(html));
  for (const file of ["core/server/services/email-service/email-templates/template.hbs", "core/server/services/member-welcome-emails/email-templates/wrapper.hbs"]) {
    const source = fs.readFileSync(path.join(root, file), "utf8");
    assert(!/Powered by Ghost|images\/powered\.png|ghost\.org\/\?via=pbg-newsletter/.test(source));
    if (manifest.icon) assert(source.includes(manifest.icon));
    assert(source.includes(manifest.home));
    assert(/unsubscribe_url|unsubscribeUrl/.test(source), "Unsubscribe controls were lost");
  }
  console.log(JSON.stringify({ productName: title, engine: "Ghost 6.73.0", templatesRendered: rendered.length, verificationSubject: "branded", verificationLogic: "unchanged", resetAndInviteTokens: "preserved", newsletterFooter: "branded", emailsSent: 0 }));
})().catch((error) => { console.error(error.message); process.exitCode = 1; });
