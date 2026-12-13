#!/usr/bin/env python3
"""Build a source-only release from an explicit allowlist. Never package an instance."""

import argparse
import hashlib
import gzip
import io
import tarfile
from pathlib import Path
from ghost_ses import __version__
from ghost_ses.render import source_archive

ROOT = Path(__file__).resolve().parent
FILES = [
    "README.md",
    "LICENSE",
    "NOTICE",
    "SECURITY.md",
    "CONTRIBUTING.md",
    "pyproject.toml",
    "MANIFEST.in",
    "release.py",
    ".gitignore",
]
DIRECTORIES = ["ghost_ses", "tests", "docs", ".github"]


def build(output, cached=None):
    bundled = ROOT / "vendor" / "mailgun-ses-proxy.tar.gz"
    source = source_archive(cached or (bundled if bundled.is_file() else None))
    output.mkdir(parents=True, exist_ok=True)
    archive = output / f"gathered-type-ses-bridge-{__version__}.tar.gz"
    prefix = f"gathered-type-ses-bridge-{__version__}"
    selected = [ROOT / name for name in FILES]
    for directory in DIRECTORIES:
        selected.extend(
            p
            for p in (ROOT / directory).rglob("*")
            if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc"
        )

    def normalize(info):
        info.uid = info.gid = 0
        info.uname = info.gname = ""
        info.mtime = 0
        info.mode = 0o644
        info.pax_headers = {}
        return info

    with (
        archive.open("wb") as raw,
        gzip.GzipFile(filename="", fileobj=raw, mode="wb", mtime=0) as compressed,
        tarfile.open(fileobj=compressed, mode="w", format=tarfile.PAX_FORMAT) as tar,
    ):
        for path in sorted(selected):
            if path.is_symlink():
                raise ValueError("Release source must not contain symlinks.")
            relative = path.relative_to(ROOT)
            if (
                any(
                    part in (".local", ".venv", "instance", "ghost-ses-instance")
                    for part in relative.parts
                )
                or ".private." in path.name
            ):
                raise ValueError("Private path rejected from source release.")
            tar.add(
                path,
                arcname=prefix + "/" + relative.as_posix(),
                recursive=False,
                filter=normalize,
            )
        info = tarfile.TarInfo(prefix + "/vendor/mailgun-ses-proxy.tar.gz")
        info.size = len(source)
        info.mode = 0o644
        tar.addfile(info, io.BytesIO(source))
    checksum = hashlib.sha256(archive.read_bytes()).hexdigest()
    archive.with_suffix(archive.suffix + ".sha256").write_text(
        checksum + "  " + archive.name + "\n"
    )
    # Verify archive contents, rather than trusting the input traversal alone.
    with tarfile.open(archive) as tar:
        for member in tar.getmembers():
            relative = Path(member.name)
            if (
                relative.is_absolute()
                or ".." in relative.parts
                or member.issym()
                or member.islnk()
            ):
                raise ValueError("Unsafe source release member.")
    return archive


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--output", type=Path, default=Path("dist"))
    p.add_argument("--source-archive", type=Path)
    args = p.parse_args()
    print(build(args.output, args.source_archive))
