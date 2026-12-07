import {readFileSync, writeFileSync} from 'node:fs';

const path = '/app/lib/core/aws-utils.ts';
const source = readFileSync(path, 'utf8');
const marker = 'const HEADER_KEYS_TO_SKIP = new Set([';
if (source.split(marker).length !== 2) {
    throw new Error('Upstream header filtering changed; review the SES compatibility patch.');
}
writeFileSync(path, source.replace(marker, `${marker}\n    "message-id",`));
console.log('Applied SES Message-Id compatibility patch.');
