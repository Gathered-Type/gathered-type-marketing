"""Build the Source variant with Khmer fonts and native-card landing templates."""
import json
from pathlib import Path
import shutil
import subprocess
import sys
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'installation'))
from theme import BRAND, DEST, NAMESPACE, PACK, ROOT, ZIP
subprocess.run([sys.executable,str(ROOT/'typography/build-theme.py')],cwd=ROOT,check=True)
THEME = ROOT/'page-studio/theme'
default_template = DEST/'default.hbs'
if not BRAND:
    default_template.write_text(default_template.read_text().replace(
        '<html lang="{{@site.locale}}">', '<html lang="{{@site.locale}}" dir=\'{{t "ltr"}}\'>'))
private_theme = BRAND / 'page-studio/theme' if BRAND else None
private_copy = json.loads((BRAND / 'page-studio/theme-copy.json').read_text()) if BRAND else {}
campaign_footer = private_copy.pop('englishCampaignFooter', None)
for source in THEME.rglob('*'):
    if not source.is_file():
        continue
    relative = source.relative_to(THEME)
    replacement = private_theme / relative if private_theme else None
    if replacement and replacement.is_file():
        source = replacement
    if BRAND and (relative.parts[0] == 'locales' or relative.name == 'landing-gate-copy.hbs'):
        continue
    if relative.parts[0] == 'locales':
        target = DEST/relative
        target.parent.mkdir(parents=True, exist_ok=True)
        upstream = json.loads(target.read_text()) if target.exists() else {}
        pack = json.loads(source.read_text())
        if pack.get('ltr') not in ('ltr', 'rtl'):
            raise ValueError(f'{source}: translate "ltr" to "ltr" or "rtl"')
        target.write_text(json.dumps({**upstream, **pack}, ensure_ascii=False, indent=2)+'\n')
    elif source.suffix == '.hbs':
        target = DEST/relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, target)
    else:
        target = DEST / ('assets' if source.suffix in ('.css', '.js') else '') / relative
        if BRAND and source.suffix == '.js':
            code = source.read_text().replace('gathered-type', NAMESPACE)
            copy = {**private_copy, 'englishCampaignFooter': campaign_footer} if relative.name == 'landing-campaign.js' else private_copy
            code = code.replace('const installationCopy = null;', 'const installationCopy = ' + json.dumps(copy, ensure_ascii=False) + ';')
            target.write_text(code)
        else:
            shutil.copy(source, target)
logo = BRAND / 'page-studio' / f'{NAMESPACE}-logo.hbs' if BRAND else ROOT / 'page-studio/logo.hbs'
shutil.copy(logo, DEST / 'partials' / f'{NAMESPACE}-logo.hbs')
shutil.copytree((BRAND or ROOT) / 'page-studio/assets', DEST / 'assets/brand', dirs_exist_ok=True)
package=json.loads((DEST/'package.json').read_text())
package['version']=f"1.7.6-{NAMESPACE}.{PACK['themeRevision']}"
package['description']=f"{PACK['shortName']} Khmer typography and visually editable landing-page templates"
# home.hbs replaces Source's homepage, the only user of these two settings.
for unused in ('header_text','background_image'):
    package['config']['custom'].pop(unused, None)
settings = package['config']['custom']
if not BRAND:
    settings.update({
    'alternate_brand': {'type': 'boolean', 'default': True, 'group': 'site-wide'},
    'brand_home_url': {'type': 'text', 'default': '', 'group': 'site-wide'},
    'brand_shop_url': {'type': 'text', 'default': '', 'group': 'site-wide'},
})
assert len(settings) <= 20
(DEST/'package.json').write_text(json.dumps(package,indent=2)+'\n')
if BRAND:
    subprocess.run(['node', str(ROOT / 'scripts/restore-published-assets.mjs'), 'theme', str(DEST)],
                   cwd=ROOT, check=True)
with zipfile.ZipFile(ZIP,'w',zipfile.ZIP_DEFLATED) as archive:
    for path in DEST.rglob('*'):
        if path.is_file():archive.write(path,path.relative_to(DEST))
print('Built', ZIP)
