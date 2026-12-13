"""Build a Source variant with selectable Khmer fonts, leaving Source installed."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import tarfile
import zipfile

import sys
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'installation'))
from theme import BRAND, DEST, NAMESPACE, PACK, ROOT, THEME_NAME, ZIP

archive = os.environ.get('SOURCE_THEME_ARCHIVE')
if archive:
    BACKUP = Path(archive).expanduser()
elif BRAND:
    BACKUP = ROOT / '.local/typography/source-live-backup.tar.gz'
else:
    raise SystemExit('Set SOURCE_THEME_ARCHIVE to the pinned Source theme archive')
if DEST.exists():
    shutil.rmtree(DEST)
DEST.mkdir(parents=True)
with tarfile.open(BACKUP) as archive:
    archive.extractall(DEST, filter='data')
package = json.loads((DEST / 'package.json').read_text())
assert package['name'] == 'source' and package['version'] == '1.7.6'
package['name'] = THEME_NAME
package['version'] = f"1.7.6-{NAMESPACE}.1"
package['description'] = f"Ghost Source with {PACK['shortName']} Khmer typography from Google Fonts"
settings = package['config']['custom']
settings['title_font']['options'] += ['Bayon', 'Kantumruy Pro']
settings['title_font']['default'] = 'Bayon'
settings['body_font']['options'] += ['Content', 'Battambang']
settings['body_font']['default'] = 'Content'
assert len(settings) <= 20
(DEST / 'package.json').write_text(json.dumps(package, indent=2) + '\n')
default = (DEST / 'default.hbs').read_text()
needle = '\n    {{ghost_head}}\n'
assert default.count(needle) == 1
default = default.replace(needle, '\n    {{ghost_head}}\n    {{> "' + NAMESPACE + '-typography"}}\n')
(DEST / 'default.hbs').write_text(default)
# Retain the upstream credit and include the trademark notice in the footer.
footer = DEST / 'partials/components/footer.hbs'
markup = footer.read_text()
assert markup.count('>Ghost</a>') == 1, 'Review Source footer for trademark changes'
markup = markup.replace('>Ghost</a>', '>Ghost®</a>')
credit = '<small lang="en" dir="ltr">Ghost is a trademark of Ghost Foundation - <a href="https://ghost.org">https://ghost.org</a></small>'
lines = markup.splitlines()
index = next(i for i, line in enumerate(lines) if '>Ghost®</a>' in line)
lines.insert(index + 1, '                <br>' + credit)
footer.write_text('\n'.join(lines) + '\n')
base_typography = BRAND / 'typography' / f'{NAMESPACE}-typography.hbs' if BRAND else ROOT / 'typography/typography.hbs'
shutil.copy(base_typography, DEST / 'partials' / f'{NAMESPACE}-typography.hbs')
shutil.copytree(ROOT / 'typography/assets', DEST / 'assets/fonts/khmer', dirs_exist_ok=True)
zip_path = ZIP
with zipfile.ZipFile(zip_path, 'w', zipfile.ZIP_DEFLATED) as archive:
    for path in DEST.rglob('*'):
        if path.is_file(): archive.write(path, path.relative_to(DEST))
print('Built', zip_path, 'from Source 1.7.6; original backup SHA256', hashlib.sha256(BACKUP.read_bytes()).hexdigest())
