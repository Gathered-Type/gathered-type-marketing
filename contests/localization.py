"""Language packs for the public forms and download response."""
import json
from pathlib import Path
import re

LANGUAGE_TAG = re.compile(r'[a-z]{2,3}(?:-[a-zA-Z0-9]{2,8})*')
PLACEHOLDER = re.compile(r'\{[a-z]+\}')
PACK_DIR = Path(__file__).with_name('locales')


def load_packs():
    packs = {path.stem: json.loads(path.read_text(encoding='utf-8'))
             for path in sorted(PACK_DIR.glob('*.json'))}
    defaults = packs['en']
    for locale, pack in packs.items():
        if not LANGUAGE_TAG.fullmatch(locale) or pack.get('direction') not in ('ltr', 'rtl'):
            raise ValueError(f'Invalid language pack: {locale}')
        for section in ('form', 'book', 'download'):
            if set(pack[section]) != set(defaults[section]):
                raise ValueError(f'Language pack {locale} has missing or extra {section} messages')
            for key, value in pack[section].items():
                if not isinstance(value, str) or not value.strip():
                    raise ValueError(f'Language pack {locale} has an empty or invalid message: {section}.{key}')
                if set(PLACEHOLDER.findall(value)) != set(PLACEHOLDER.findall(defaults[section][key])):
                    raise ValueError(f'Language pack {locale} has invalid placeholders: {section}.{key}')
        if not isinstance(pack.get('name'), str) or not pack['name'].strip():
            raise ValueError(f'Missing language name: {locale}')
    return packs


PACKS = load_packs()


def supported_locale(value):
    return isinstance(value, str) and value in PACKS
