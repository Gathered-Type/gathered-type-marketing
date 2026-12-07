const { execFileSync } = require('node:child_process');
const { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } = require('node:fs');
const { basename, dirname, join, resolve, relative, isAbsolute } = require('node:path');

const marker = '.installation-required';
const defaultRoot = resolve(__dirname, '..');

function regularFile(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size === 0) throw new Error(`Missing installation file: ${path}`);
  return path;
}

function json(path) {
  return JSON.parse(readFileSync(regularFile(path), 'utf8'));
}

function privateTree(root) {
  if (!existsSync(join(root, '.git'))) return false;
  try {
    return Boolean(execFileSync('git', ['-C', root, 'ls-files', '--', marker], { encoding: 'utf8' }).trim());
  } catch (error) {
    throw new Error('Cannot verify the installation marker in this checkout', { cause: error });
  }
}

function fileInside(root, name) {
  if (typeof name !== 'string' || !name || isAbsolute(name) || name.split('/').some(part => part === '..' || part === '.')) {
    throw new Error('Invalid installation pack file path');
  }
  const file = join(root, name);
  if (relative(root, file) !== name) throw new Error('Invalid installation pack file path');
  return regularFile(file);
}

function validate(pack, defaults, expected) {
  if (!pack || Object.keys(pack).length !== Object.keys(defaults).length ||
      Object.keys(defaults).some(key => typeof pack[key] !== typeof defaults[key])) {
    throw new Error('Invalid installation pack fields');
  }
  if (pack.phoneCallingCode && !/^[1-9][0-9]{0,2}$/.test(pack.phoneCallingCode)) {
    throw new Error('Invalid installation phone calling code');
  }
  if (!pack.name.trim() || !/^[a-z][a-z0-9-]*$/.test(pack.namespace) ||
      !/^(?:[a-z0-9-]+\.)+[a-z]{2,63}$/.test(pack.landingDomain)) {
    throw new Error('Invalid installation identity, namespace or landing domain');
  }
  if (expected && pack.namespace !== expected) {
    throw new Error(`Expected installation namespace "${expected}" but resolved "${pack.namespace}"`);
  }
  for (const key of ['locale', 'publicationLocale', 'staffLocale']) {
    if (Intl.getCanonicalLocales(pack[key]).length !== 1) throw new Error(`Invalid installation ${key}`);
  }
  for (const key of ['publicOrigin', 'emailIcon', 'emailHome', 'shop']) {
    if (!pack[key] && ['emailIcon', 'shop'].includes(key)) continue;
    const url = new URL(pack[key]);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
      throw new Error(`Invalid installation ${key}`);
    }
  }
  if (!Array.isArray(pack.reservedNames) ||
      !pack.reservedNames.every(name => typeof name === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name))) {
    throw new Error('Invalid installation reserved names');
  }
  if (pack.contactLocales !== null && (!Array.isArray(pack.contactLocales) || !pack.contactLocales.includes('en') ||
      new Set(pack.contactLocales).size !== pack.contactLocales.length ||
      !pack.contactLocales.every(locale => typeof locale === 'string' && /^[a-z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/.test(locale)))) {
    throw new Error('Invalid installation Contacts locales');
  }
  return pack;
}

function resolveInstallation(root = defaultRoot, expected = process.env.EXPECT_INSTALLATION) {
  const defaults = json(join(root, 'installation/defaults.json'));
  const markerPath = join(root, marker);
  if (!lstatSync(markerPath, { throwIfNoEntry: false })) {
    // An archive or Docker context may have the installation pack but no Git metadata.
    const orphan = readdirSync(root, { withFileTypes: true }).some(entry =>
      entry.isDirectory() && lstatSync(join(root, entry.name, 'brand'), { throwIfNoEntry: false }));
    if (orphan || privateTree(root)) throw new Error('Private checkout is missing its installation marker');
    return { pack: validate(defaults, defaults, expected), brand: null };
  }
  const directory = readFileSync(regularFile(markerPath), 'utf8').trim();
  if (!/^[a-z0-9][a-z0-9._-]*\/brand$/i.test(directory)) {
    throw new Error('Invalid installation pack location in marker');
  }
  const brand = dirname(fileInside(root, directory + '/pack.json'));
  const required = json(join(brand, 'files.json'));
  if (!Array.isArray(required) || !required.includes('pack.json') || new Set(required).size !== required.length) {
    throw new Error('Invalid private installation file list');
  }
  for (const name of required) fileInside(brand, name);
  return { pack: validate(json(join(brand, 'pack.json')), defaults, expected), brand };
}

function generatedPath(path, root = defaultRoot) {
  let parent = resolve(path);
  const components = [];
  while (!existsSync(parent)) {
    components.unshift(basename(parent));
    parent = dirname(parent);
  }
  const target = resolve(realpathSync(parent), ...components);
  const checkout = realpathSync(root);
  const local = relative(checkout, target);
  if (local === "" || (!local.startsWith("../") && !isAbsolute(local) && local !== "outputs" && !local.startsWith("outputs/"))) {
    throw new Error("Use an output path outside the checkout or under outputs/");
  }
  return target;
}

module.exports = { generatedPath, resolveInstallation };
