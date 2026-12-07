"""Stream a seekable-reader ZIP64 archive of the locally stored Ghost content."""
import json
import os
import stat
import sys
import zipfile
from collections import Counter


ROOTS = ("images", "media", "files", "themes", "settings")
SETTINGS = {"routes.yaml", "redirects.yaml", "redirects.json"}
DATABASE_SUFFIXES = (
    ".db", ".sqlite", ".sqlite3", ".sql", ".sql.gz", ".dump",
    ".db-wal", ".db-shm", ".db-journal", ".sqlite-wal", ".sqlite-shm", ".sqlite-journal",
    ".sqlite3-wal", ".sqlite3-shm", ".sqlite3-journal",
)
READ_ONLY = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
MAX_ENTRIES = 50_000
MAX_INDEX_BYTES = 8 * 1024 * 1024
MAX_DEPTH = 64
# The documented Linux extraction uses absolute paths under /restore.
MAX_PATH_BYTES = 4000


def identity(info):
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


class Content:
    def __init__(self, archive):
        self.archive = archive
        self.skipped = Counter()
        self.examples = []
        self.file_count = 0
        self.file_bytes = 0
        self.problem_path = None
        self.index_bytes = 0

    def skip(self, path, reason):
        self.skipped[reason] += 1
        if self.problem_path is None and reason in {"unreadable", "directory_changed"}:
            self.problem_path = path
        if len(self.examples) < 25:
            self.examples.append({"name": path[:160], "reason": reason})

    def reserve(self, path):
        # Budget the in-memory index, including its name and ZIP64 fields.
        self.index_bytes += len(path.encode("utf-8")) + 80
        if len(self.archive.filelist) >= MAX_ENTRIES or self.index_bytes > MAX_INDEX_BYTES:
            raise ValueError("archive index limit")

    def file(self, parent, name, path, before):
        try:
            pinned = os.open(name, os.O_PATH | os.O_NOFOLLOW, dir_fd=parent)
        except FileNotFoundError:
            self.skip(path, "changed")
            return
        except OSError:
            self.skip(path, "unreadable")
            return
        try:
            opened = os.fstat(pinned)
            if not stat.S_ISREG(opened.st_mode) or identity(before) != identity(opened):
                self.skip(path, "changed")
                return
            # Reopen only this verified regular inode. The original path may
            # now point at a symlink, FIFO or device.
            try:
                source = open(f"/proc/self/fd/{pinned}", "rb")
            except OSError:
                self.skip(path, "unreadable")
                return
        finally:
            os.close(pinned)
        with source:
            fd = source.fileno()
            self.reserve(path)
            remaining = opened.st_size
            reason = None
            # A stored entry can contain an arbitrarily large file. Reading at
            # most the original size also bounds work on a file being appended.
            with self.archive.open(path, "w", force_zip64=True) as entry:
                while remaining:
                    try:
                        data = source.read(min(remaining, 256 * 1024))
                    except OSError:
                        reason = "unreadable"
                        break
                    if not data:
                        reason = "changed"
                        break
                    entry.write(data)
                    remaining -= len(data)
                try:
                    if identity(os.fstat(fd)) != identity(before) or identity(
                        os.stat(name, dir_fd=parent, follow_symlinks=False)
                    ) != identity(before):
                        reason = reason or "changed"
                except FileNotFoundError:
                    reason = reason or "changed"
                except OSError:
                    reason = "unreadable"
            if reason:
                # stdout cannot rewind. ZIP readers use the central directory,
                # which excludes this provisional entry. Restore must seek.
                self.archive.filelist.pop()
                del self.archive.NameToInfo[path]
                self.index_bytes -= len(path.encode("utf-8")) + 80
                self.skip(path, reason)
            else:
                self.file_count += 1
                self.file_bytes += opened.st_size

    def directory(self, parent, name, path, before, depth):
        try:
            fd = os.open(name, READ_ONLY | os.O_DIRECTORY, dir_fd=parent)
        except (FileNotFoundError, NotADirectoryError):
            self.skip(path, "directory_changed")
            return
        except OSError:
            self.skip(path, "unreadable")
            return
        try:
            opened = os.fstat(fd)
            if (opened.st_dev, opened.st_ino) != (before.st_dev, before.st_ino):
                self.skip(path, "directory_changed")
                return
            self.reserve(path + "/")
            self.archive.mkdir(path, mode=0o755)
            if path == "settings":
                for child in sorted(SETTINGS):
                    self.visit(fd, child, path + "/" + child, depth + 1, optional=True)
            else:
                with os.scandir(fd) as entries:
                    for entry in entries:
                        self.visit(fd, entry.name, path + "/" + entry.name, depth + 1)
        finally:
            os.close(fd)

    def visit(self, parent, name, path, depth, optional=False):
        try:
            info = os.stat(name, dir_fd=parent, follow_symlinks=False)
        except FileNotFoundError:
            if not optional:
                self.skip(path, "changed")
            return
        except OSError:
            self.skip(path, "unreadable")
            return
        # Linux filenames may contain undecodable bytes. A ZIP restore must
        # round-trip UTF-8 names, and backslashes are separators on some readers.
        if "\\" in name or any(0xD800 <= ord(char) <= 0xDFFF for char in name):
            self.skip(path, "unsafe_name")
        elif stat.S_ISLNK(info.st_mode):
            try:
                bundled = path in {"themes/source", "themes/casper"} and os.readlink(
                    name, dir_fd=parent
                ) == "/var/lib/ghost/current/content/" + path
            except OSError:
                self.skip(path, "unreadable")
                return
            self.skip(path, "bundled_theme" if bundled else "unsupported_type")
        elif not (stat.S_ISDIR(info.st_mode) or stat.S_ISREG(info.st_mode)):
            self.skip(path, "unsupported_type")
        elif path == "images/size" or name.lower().endswith(DATABASE_SUFFIXES) or (
            path.startswith("themes/") and name in {".git", "node_modules", ".cache", "logs"}
        ):
            self.skip(path, "excluded")
        elif len(path.encode("utf-8")) > MAX_PATH_BYTES:
            self.skip(path, "path_too_long")
        elif stat.S_ISDIR(info.st_mode) and (depth == 1 or not path.startswith("settings/")):
            if depth >= MAX_DEPTH:
                self.skip(path, "unsafe_name")
            else:
                self.directory(parent, name, path, info, depth)
        elif stat.S_ISREG(info.st_mode) and depth > 1:
            self.file(parent, name, path, info)
        else:
            self.skip(path, "unsupported_type")


def main(root):
    fd = os.open(root, READ_ONLY | os.O_DIRECTORY)
    try:
        with zipfile.ZipFile(sys.stdout.buffer, "w", compression=zipfile.ZIP_STORED) as archive:
            content = Content(archive)
            for name in ROOTS:
                content.visit(fd, name, name, 1, optional=True)
        sys.stdout.buffer.flush()
        print(json.dumps({
            "fileCount": content.file_count,
            "fileBytes": content.file_bytes,
            "problemPath": content.problem_path,
            "skipped": dict(content.skipped),
            "examples": content.examples,
        }), file=sys.stderr)
    finally:
        os.close(fd)


if __name__ == "__main__":
    main(sys.argv[1])
