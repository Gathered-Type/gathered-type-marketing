// Pinned, text-only changes to system-generated emails. Authentication, tokens,
// data identifiers, authored newsletter content and upstream licences stay intact.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const installationFile = path.join(__dirname, "installation.json");
const installation = fs.existsSync(installationFile)
  ? require(installationFile)
  : require("../installation/resolve.cjs").resolveInstallation().pack;
const BRAND = process.env.BRAND_NAME || installation.name;
function attributeURL(value) {
  const url = new URL(value);
  assert(["http:", "https:"].includes(url.protocol) && !url.username && !url.password,
    "Email brand URLs must be HTTP(S) without credentials");
  return url.href.replace(/&/g, "&amp;").replace(/'/g, "&#39;").replace(/[{}]/g, (char) => encodeURIComponent(char));
}
const icon = process.env.BRAND_ICON_URL || installation.emailIcon;
const ICON = icon ? attributeURL(icon) : "";
const HOME = attributeURL(process.env.BRAND_HOME_URL || installation.emailHome);

function templateBranding(source, name) {
  return source
    .replace(/<p\b[^>]*>[\s\S]*?<\/p>/g, (paragraph) => {
      const opening = paragraph.slice(0, paragraph.indexOf(">") + 1);
      if (paragraph.includes("No idea what Ghost is?")) return opening + "Manage pages and email updates with {{productName}}.</p>";
      if (paragraph.includes("is using Ghost to publish things on the internet!")) {
        return opening + (name.includes("by-api-key")
          ? "You've been invited to join <strong>{{blogName}}</strong>. Use the link below to activate your staff account.</p>"
          : "{{invitedByName}} has invited you to join <strong>{{blogName}}</strong>. Use the link below to activate your staff account.</p>");
      }
      return paragraph;
    })
    .replace(/<img\b[^>]*src="https:\/\/static\.ghost\.org\/v[\d.]+\/images\/ghost-orb-\d+\.png"[^>]*>/g,
      (image) => ICON ? image.replace(/https:\/\/static\.ghost\.org[^"]+/, () => ICON) : "")
    .replace(/\bGhost\b/g, "{{productName}}")
    .replace(/https?:\/\/(?:www\.)?ghost\.org\/?/g, () => HOME);
}
exports.templateBranding = templateBranding;

function apply(root) {
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, "package.json"))).version, "6.73.0", "Review branding patches before changing the engine version");
  const manifest = [];
  function update(file, change) {
    const target = path.join(root, file);
    const before = fs.readFileSync(target, "utf8");
    const after = change(before);
    assert.notEqual(after, before, "Expected branding text not found: " + file);
    fs.writeFileSync(target, after);
    const sha = (value) => createHash("sha256").update(value).digest("hex");
    manifest.push({ file, before: sha(before), after: sha(after) });
  }
  update("core/server/auth/session/session-service.js", (source) => {
    const original = "${token} is your Ghost sign in verification code";
    assert.equal(source.split(original).length, 2);
    return source.replace(original, () => '${token} is your ${siteTitle || ' + JSON.stringify(BRAND) + '} sign-in verification code');
  });
  update("core/server/auth/setup.js", (source) => {
    assert(source.includes("yourNewGhostBlog: 'Your New Ghost Site'"));
    assert(source.includes("subject: tpl(messages.yourNewGhostBlog),"));
    return source.replace("yourNewGhostBlog: 'Your New Ghost Site'", "yourNewGhostBlog: 'Your new {productName} site'")
      .replace("const mail = require('../lib/mail');", "const mail = require('../lib/mail');\nconst productSettings = require('../../shared/settings-cache');")
      .replace("subject: tpl(messages.yourNewGhostBlog),", () => 'subject: tpl(messages.yourNewGhostBlog, {productName: productSettings.get("title") || ' + JSON.stringify(BRAND) + '}),');
  });
  update("core/server/lib/mail/ghost-mailer.js", (source) => {
    const quote = String.fromCharCode(39);
    const escaped = JSON.stringify(BRAND + " at {domain}").slice(1, -1)
      .replaceAll(quote, String.fromCharCode(92) + quote);
    return source.replace("title: 'Ghost at {domain}'", () => "title: " + quote + escaped + quote);
  });
  update("core/server/lib/mail/email-content-generator.js", (source) => {
    const original = "const htmlContent = compiled(data);";
    assert(source.includes(original));
    assert(source.includes("siteTitle: this.getSiteTitle(),"));
    return source.replace("siteTitle: this.getSiteTitle(),", () => 'siteTitle: this.getSiteTitle(),\n      productName: _.escape(this.getSiteTitle() || ' + JSON.stringify(BRAND) + '),')
      .replace(original, "const htmlContent = compiled(data).split(new URL('/ghost/', this.getSiteUrl()).href).join(new URL('/admin/', this.getSiteUrl()).href);");
  });
  const templates = "core/server/lib/mail/templates";
  for (const subdir of ["", "raw"]) for (const name of fs.readdirSync(path.join(root, templates, subdir)).filter((name) => name.endsWith(".html"))) {
    const file = path.join(templates, subdir, name);
    if (/\bGhost\b|static\.ghost\.org/.test(fs.readFileSync(path.join(root, file), "utf8"))) update(file, (source) => templateBranding(source, name));
  }
  for (const file of ["core/server/services/email-service/email-templates/template.hbs", "core/server/services/member-welcome-emails/email-templates/wrapper.hbs"]) {
    update(file, (source) => {
      const original = '<a href="https://ghost.org/?via=pbg-newsletter"><img src="https://static.ghost.org/v4.0.0/images/powered.png" border="0" width="142" height="30" class="gh-powered" alt="Powered by Ghost"></a>';
      assert(source.includes(original));
      const title = file.includes("member-welcome") ? "{{siteTitle}}" : "{{site.title}}";
      const image = ICON ? `<img src="${ICON}" border="0" width="24" height="24" alt="" style="vertical-align:middle;margin-right:6px">` : "";
      return source.replace(original, () => `<a href="${HOME}" style="color:inherit;text-decoration:none">${image}${title}</a>`);
    });
  }
  fs.writeFileSync(path.join(root, installation.namespace + "-branding.json"), JSON.stringify({ product: BRAND, engine: "Ghost", version: "6.73.0", icon: ICON, home: HOME, patches: manifest }, null, 2));
  console.log(JSON.stringify({ product: BRAND, version: "6.73.0", patchedFiles: manifest.length }));
  return manifest;
}
exports.apply = apply;
if (require.main === module) apply(process.argv[2] || "/var/lib/ghost/current");
