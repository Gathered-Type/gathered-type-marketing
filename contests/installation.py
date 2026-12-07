"""Read generated installation defaults in the container or resolve a checkout."""

import json
from pathlib import Path
import subprocess

DIRECTORY = Path(__file__).resolve().parent
GENERATED = DIRECTORY / 'installation.json'
if GENERATED.is_file():
    INSTALLATION = json.loads(GENERATED.read_text())
    REGISTRY = DIRECTORY / 'campaigns.json'
    OVERRIDES = DIRECTORY / 'legacy-import.json'
else:
    ROOT = DIRECTORY.parent
    INSTALLATION = json.loads(subprocess.check_output(
        ['node', str(ROOT / 'scripts/prepare-installation.mjs'), '-'],
    ))
    if INSTALLATION['private']:
        directory = (ROOT / '.installation-required').read_text().strip()
        site_data = ROOT / directory / 'contests'
    else:
        site_data = DIRECTORY
    REGISTRY = site_data / 'campaigns.json'
    OVERRIDES = site_data / 'legacy-import.json'

LEGACY_IMPORT = json.loads(OVERRIDES.read_text()) if OVERRIDES.is_file() else {}
