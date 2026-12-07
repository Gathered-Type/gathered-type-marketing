"""Shared installation settings for the two Ghost theme build entry points."""

import json
import os
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parent.parent
PACK = json.loads(subprocess.check_output(
    ['node', str(ROOT / 'scripts/prepare-installation.mjs'), '-'],
))
BRAND = ROOT / (ROOT / '.installation-required').read_text().strip() if PACK['private'] else None
NAMESPACE = PACK['namespace']
OUTPUT = Path(os.environ.get('MARKETING_THEME_OUTPUT', ROOT / 'outputs')).resolve()
if OUTPUT.is_relative_to(ROOT) and not OUTPUT.is_relative_to(ROOT / 'outputs'):
    raise ValueError('Use a theme output path outside the checkout or under outputs/')
THEME_NAME = NAMESPACE + '-source'
DEST = OUTPUT / THEME_NAME
ZIP = OUTPUT / (THEME_NAME + '.zip')
