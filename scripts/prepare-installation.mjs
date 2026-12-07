import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import installer from '../installation/resolve.cjs';

const destination = process.argv[2];
if (!destination || process.argv.length !== 3) {
  console.error('Usage: node scripts/prepare-installation.mjs <installation.json|->');
  process.exitCode = 2;
} else {
  const { pack, brand } = installer.resolveInstallation();
  const resolved = JSON.stringify({ ...pack, private: Boolean(brand) }, null, 2) + '\n';
  if (destination === '-') {
    process.stdout.write(resolved);
  } else {
    const target = installer.generatedPath(destination);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, resolved);
  }
}
