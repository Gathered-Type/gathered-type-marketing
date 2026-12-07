import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import installer from '../installation/resolve.cjs';

const sha256 = (value) => createHash('sha256').update(value).digest('hex');

function applyDelta(source, delta, key) {
  const original = source.slice(0, -1).split('\n');
  const result = [];
  let cursor = 0;
  let active = false;
  for (const line of delta.slice(0, -1).split('\n').slice(2)) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@$/.exec(line);
    if (header) {
      const start = Number(header[1]) - (header[2] === '0' ? 0 : 1);
      if (start < cursor) throw new Error(`Overlapping published asset delta: ${key}`);
      result.push(...original.slice(cursor, start));
      cursor = start;
      active = true;
      continue;
    }
    const kind = line[0], text = line.slice(1);
    if (!active || ![' ', '+', '-'].includes(kind)) throw new Error(`Invalid published asset delta: ${key}`);
    if (kind !== '+') {
      if (original[cursor++] !== text) throw new Error(`Published asset delta context changed: ${key}`);
    }
    if (kind !== '-') result.push(text);
  }
  result.push(...original.slice(cursor));
  return result.join('\n') + '\n';
}

export function restorePublishedAssets({ brand, pack }, service, output) {
  if (!brand) return;
  const directory = join(brand, 'browser-compat');
  const assets = JSON.parse(readFileSync(join(directory, 'assets.json'), 'utf8'));
  for (const [key, entry] of Object.entries(assets)) {
    if (!key.startsWith(service + '/')) continue;
    if (entry.skipWhenSiteIconEnabled && pack.studioSiteIcon) continue;
    const name = key.slice(service.length + 1);
    const file = join(output, name);
    if (relative(output, file) !== name || name.split('/').includes('..') || !/^[\w.-]+\.patch$/.test(entry.patch)) {
      throw new Error(`Invalid published asset path: ${key}`);
    }
    const source = readFileSync(file, 'utf8');
    if (!source.endsWith('\n') || sha256(source) !== entry.shared) {
      throw new Error(`Reviewed compatibility input changed: ${key}`);
    }
    const delta = readFileSync(join(directory, entry.patch), 'utf8');
    const published = applyDelta(source, delta, key);
    if (sha256(published) !== entry.published) throw new Error(`Published asset checksum changed: ${key}`);
    writeFileSync(file, published);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , service, output] = process.argv;
  if (!service || !output) throw new Error('Usage: restore-published-assets.mjs <service> <output-directory>');
  restorePublishedAssets(installer.resolveInstallation(), service, installer.generatedPath(output));
}
