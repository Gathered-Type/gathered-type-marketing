"""Fetch WOFF2 files and their OFL licences from Google Fonts."""
import hashlib
import json
from pathlib import Path
import re
import urllib.request

DEST = Path(__file__).parent / 'assets'
DEST.mkdir(parents=True, exist_ok=True)
families = {'Bayon': 'bayon', 'Content': 'content', 'Battambang': 'battambang', 'Kantumruy Pro': 'kantumruypro'}
url = 'https://fonts.googleapis.com/css2?family=Bayon&family=Content:wght@400;700&family=Battambang:wght@400;700&family=Kantumruy+Pro:wght@600&display=swap'
headers = {'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36'}
css = urllib.request.urlopen(urllib.request.Request(url, headers=headers)).read().decode()
manifest = {'provider': 'Google Fonts', 'stylesheet': url, 'files': [], 'families': families}
for font_url in dict.fromkeys(re.findall(r'url\((https://[^)]+)\)', css)):
    data = urllib.request.urlopen(font_url).read()
    digest = hashlib.sha256(data).hexdigest()
    name = 'khmer-' + digest[:16] + '.woff2'
    assert data[:4] == b'wOF2', 'Expected WOFF2 from Google Fonts'
    (DEST / name).write_bytes(data)
    css = css.replace(font_url, name)
    manifest['files'].append({'file': name, 'source': font_url, 'sha256': digest, 'bytes': len(data)})
for name, folder in families.items():
    license_url = 'https://raw.githubusercontent.com/google/fonts/main/ofl/' + folder + '/OFL.txt'
    (DEST / (folder + '-OFL.txt')).write_bytes(urllib.request.urlopen(license_url).read())
(DEST / 'khmer-fonts.css').write_text(css)
(DEST / 'manifest.json').write_text(json.dumps(manifest, indent=2))
print('Downloaded', len(manifest['files']), 'WOFF2 files for', ', '.join(families))
