import { copyFileSync, cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import installer from '../installation/resolve.cjs';
import { restorePublishedAssets } from './restore-published-assets.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const [, , service, output] = process.argv;
if (!output || process.argv.length !== 4) {
  throw new Error('Usage: build-service-files.mjs <service> <output-directory>');
}
const destination = installer.generatedPath(output, root);
const { pack, brand } = installer.resolveInstallation(root);
const publicPack = JSON.parse(readFileSync(join(root, 'installation/defaults.json'), 'utf8'));

function copyFrom(source, files) {
  for (const file of files) cpSync(join(source, file), join(destination, file), { recursive: true });
}

function write(name, value) {
  writeFileSync(join(destination, name), value);
}

function writeJson(name, value) {
  write(name, JSON.stringify(value, null, 2) + '\n');
}

function datasetName(namespace) {
  return namespace.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
}

function contactFiles() {
  const source = join(root, 'contests');
  copyFrom(source, [
    'installation.py', 'localization.py', 'service.py', 'validation.py', 'campaigns.py', 'campaign_services.py',
    'campaign_contacts.py', 'legacy_import.py', 'legacy_quality.py',
    ...(pack.contactLocales?.map(locale => `locales/${locale}.json`) ?? ['locales']),
    'signup-form.css', 'basecoat-forms.css', 'basecoat-LICENSE.md',
  ]);
  copyFileSync(join(brand ? join(brand, 'contests') : source, 'campaigns.json'), join(destination, 'campaigns.json'));
  if (brand) {
    copyFrom(join(brand, 'contests'), ['legacy-import.json']);
    write('basecoat-forms.css', namespaced(readFileSync(join(source, 'basecoat-forms.css'), 'utf8')));
  }
  for (const name of ['widget.js', 'event-widget.js', 'signup-form.mjs']) {
    let code = readFileSync(join(source, name), 'utf8');
    if (brand) {
      code = code.replaceAll(publicPack.namespace, pack.namespace)
        .replaceAll(datasetName(publicPack.namespace), datasetName(pack.namespace));
    }
    if (brand && name.endsWith('widget.js')) {
      code = code.replace(
        "host.dataset.loadError || (!(host.dataset.language || host.closest('[lang]')?.lang)?.startsWith('km')?",
        "host.dataset.language==='en'?",
      ).replace("ម្ដងទៀត។');", "ម្ដងទៀត។';");
    }
    if (brand && name === 'signup-form.mjs') {
      const copy = JSON.parse(readFileSync(join(brand, 'contests/form-copy.json')));
      const packs = Object.fromEntries(Object.entries(copy).map(([locale, form]) => {
        const path = `locales/${locale}.json`;
        const translations = JSON.parse(readFileSync(join(source, path)));
        translations.form.phoneHelp = form.phoneHelp;
        translations.form.phoneError = form.phoneError;
        writeJson(path, translations);
        return [locale, { direction: translations.direction, form: { ...translations.form, ...form } }];
      }));
      const installed = { shortName: pack.shortName, landingDomain: pack.landingDomain, locale: pack.locale, timeZone: pack.timeZone, packs };
      code = code.replace('const installed = null;', `const installed = ${JSON.stringify(installed)};`);
    }
    write(name, code);
  }
}


function namespaced(code) {
  return code.replaceAll(publicPack.name, pack.name)
    .replaceAll(publicPack.shortName, pack.shortName)
    .replaceAll(publicPack.namespace.toUpperCase().replaceAll('-', '_'), pack.namespace.toUpperCase())
    .replaceAll(publicPack.namespace, pack.namespace)
    .replaceAll(datasetName(publicPack.namespace), datasetName(pack.namespace))
    .replaceAll(publicPack.publicOrigin, pack.publicOrigin)
    .replaceAll(publicPack.landingDomain, pack.landingDomain);
}

function studioFiles() {
  const source = join(root, 'page-studio');
  copyFrom(source, [
    'server.mjs', 'admin-paths.mjs', 'names.mjs', 'ai.mjs', 'shop-books.mjs', 'public',
    'backups.mjs', 'backup-policy.mjs', 'backup-schema-v1.mjs', 'backup-mysql.mjs',
    'backup-stream.mjs', 'backup-storage.mjs', 'backup-schema-v2.mjs', 'backup-schema-v3.mjs',
    'backup-content.mjs', 'backup-content.py', 'backup-schema-v4.mjs', 'backup-schema-v5.mjs',
  ]);
  const identity = brand ? join(brand, 'page-studio') : source;
  copyFrom(identity, ['starters.json', 'library.json']);
  mkdirSync(join(destination, 'assets'), { recursive: true });
  for (const icon of pack.studioExplicitBrandConfig ? ['icon', 'logo'] : ['icon']) {
    const name = `${pack.namespace}-${icon}.png`;
    copyFileSync(join(identity, 'assets', name), join(destination, 'assets', name));
  }
  if (!brand) return;
  const copy = JSON.parse(readFileSync(join(identity, 'site-copy.json'), 'utf8'));
  const appFiles = ['server.mjs', 'names.mjs', 'ai.mjs'];
  const publicDirectory = join(destination, 'public');
  if (!pack.studioExplicitBrandConfig) {
    for (const filename of ['studio-language.mjs', 'studio-es.mjs']) {
      rmSync(join(publicDirectory, filename));
    }
  }
  for (const filename of readdirSync(publicDirectory)) {
    if (/\.(?:m?js|css)$/.test(filename)) appFiles.push(`public/${filename}`);
  }
  for (const filename of appFiles) {
    const path = join(destination, filename);
    let code = readFileSync(path, 'utf8');
    for (const [from, to] of Object.entries(copy[filename] ?? {})) {
      if (!code.includes(from)) throw new Error(`Missing installation copy in ${filename}: ${from}`);
      code = code.replaceAll(from, to);
    }
    code = namespaced(code);
    if (filename === 'server.mjs') {
      code = code.replace('const installed = null;', `const installed = ${JSON.stringify(pack)};`);
    }
    if (filename === 'names.mjs') {
      code = code.replace('const installationReservedNames = [];', `const installationReservedNames = ${JSON.stringify(pack.reservedNames)};`);
    }
    if (!pack.studioExplicitBrandConfig && filename === 'public/dashboard.mjs') {
      const shippedHelpers = [
        `const studioLanguage = () => ${JSON.stringify(pack.staffLocale)};`,
        'const studioLanguageSelect = () => document.createDocumentFragment();',
        String.raw`const t = (english, values = {}) => english.replace(/\{(\w+)\}/g, (token, name) => Object.hasOwn(values, name) ? String(values[name]) : token);`,
      ].join('\n');
      code = code.replace("import {studioLanguage, studioLanguageSelect, t} from './studio-language.mjs';", shippedHelpers);
    }
    if (filename === 'public/branding.js') {
      code = code.replace('const useSiteIcon = true;', `const useSiteIcon = ${pack.studioSiteIcon};`);
    }
    if (filename === 'public/wizard.js') {
      const { locale, landingDomain, shop, readerName: logoAlt } = pack;
      const logo = `/assets/brand/${pack.namespace}-logo.png`;
      const wizard = { locale, landingDomain, shop, logo, logoAlt };
      code = code.replace('const installed = null;', `const installed = ${JSON.stringify(wizard)};`);
      if (locale === 'km') {
        code = code.replace(
          /const readerPrice = amount => localizedBook\(\)[\s\S]*?;(?=\n  async function loadBookLanguage)/,
          'const readerPrice = amount => `$${Number(amount).toFixed(2)}`;',
        );
      }
    }
    if (filename === 'public/cards.mjs') {
      code = code.replace('const installedLandingDomain = "";\n\n', '')
        .replace('installedLandingDomain ? `https://${book.slug}.${installedLandingDomain}/` : `/${book.slug}/`',
          '`https://${book.slug}.' + pack.landingDomain + '/`');
    }
    if (!pack.studioExplicitBrandConfig && filename === 'public/campaigns.css') {
      code = code.replace(/^(?:\.plm-home > \.plm-studio-language|\.plm-studio-language select)[^\n]*\n/gm, '').trimEnd() + '\n';
    }
    if (filename === 'public/book-pages.mjs') {
      code = code.replace('const installedShop = "";\nconst shop = installedShop || globalThis.marketingBrand?.shop || "";',
        `const shop = ${JSON.stringify(pack.shop)};`);
      if (pack.locale === 'km') {
        const start = code.indexOf('// Use the Showcase template for a translated wizard page');
        const end = code.indexOf('\n}\n', start) + 3;
        if (start < 0 || end < 3) throw new Error('Localized Showcase export missing');
        code = code.slice(0, start) + code.slice(end);
      }
    }
    const logo = `/assets/brand/${pack.namespace}-logo.png`;
    code = code.replace('const privateStudio = false;', 'const privateStudio = true;')
      .replace('const installedShop = "";', `const installedShop = ${JSON.stringify(pack.shop)};`)
      .replace('const installedLandingDomain = "";', `const installedLandingDomain = ${JSON.stringify(pack.landingDomain)};`)
      .replace('const installedLogo = "";', `const installedLogo = ${JSON.stringify(logo)};`)
      .replace("const installedStaffLocale = '';", `const installedStaffLocale = ${JSON.stringify(pack.staffLocale)};`)
      .replace('const lookFormat = "svg";', `const lookFormat = ${JSON.stringify(pack.lookFormat)};`);
    if (['public/wizard.js', 'public/look-preview.mjs'].includes(filename) && pack.lookFormat !== publicPack.lookFormat) {
      code = code.replace(/(looks\/[^\r\n]*?)\.svg/g, `$1.${pack.lookFormat}`);
    }
    write(filename, code);
  }
  for (const filename of readdirSync(join(identity, 'public/looks'))) {
    const previewDirectory = join(publicDirectory, 'looks');
    if (filename.endsWith('.webp')) rmSync(join(previewDirectory, filename.replace(/\.webp$/, '.svg')), { force: true });
    copyFileSync(join(identity, 'public/looks', filename), join(previewDirectory, filename));
  }
}

function relayFiles() {
  const source = join(root, 'landing-relay');
  mkdirSync(join(destination, 'nginx'));
  copyFrom(source, ['nginx/19-companion.envsh']);
  const origin = brand ? join(brand, 'landing-relay') : source;
  copyFrom(origin, ['nginx/relay.conf.template', 'nginx/relay-common.inc.template', 'nginx/relay-headers.inc.template']);
}

function mockupFiles() {
  const prefix = 'page-studio/mockups';
  copyFrom(root, [
    'typography/assets', ...['package.json', 'service.mjs', 'physical.mjs', 'stage.html', 'materials.js'].map(file => `${prefix}/${file}`),
  ]);
  if (brand) {
    copyFrom(brand, [`${prefix}/materials`]);
    const stage = `${prefix}/stage.html`;
    write(stage, readFileSync(join(destination, stage), 'utf8').replace('<html lang="en">', `<html lang="${pack.locale}">`).replace(
      '<!-- installation materials -->', '<script src="/page-studio/mockups/materials.js"></script>',
    ));
  }
}

function proxyFiles() {
  write('nginx.conf', namespaced(readFileSync(join(root, 'nginx.conf'), 'utf8')));
}

function staticClientFiles() {
  let code = namespaced(readFileSync(join(root, 'landing-client/campaign.js'), 'utf8'));
  if (brand) {
    const { shortName: name, readerName, locale } = pack;
    code = code.replace('const installed = null;', `const installed = ${JSON.stringify({ name, readerName, locale })};`);
  }
  write('campaign.js', code);
}

const services = {
  contests: contactFiles,
  'page-studio': studioFiles,
  'landing-relay': relayFiles,
  mockups: mockupFiles,
  proxy: proxyFiles,
  'landing-client': staticClientFiles,
};
if (!Object.hasOwn(services, service)) throw new Error(`Unknown service: ${service}`);
mkdirSync(destination, { recursive: true });
writeJson('installation.json', { ...pack, private: Boolean(brand) });
services[service]();
restorePublishedAssets({ brand, pack }, service, destination);
