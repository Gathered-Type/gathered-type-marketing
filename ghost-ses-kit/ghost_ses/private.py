"""Private, atomic files and a crash-safe per-instance advisory lock (POSIX)."""

from contextlib import contextmanager
import fcntl
import json
import os
from pathlib import Path
import secrets
import stat


class PrivateFiles:
    def __init__(self, directory):
        self.path = Path(directory).absolute()
        if self.path.is_symlink():
            raise ValueError("Instance directory must not be a symlink.")
        self.path.mkdir(parents=True, exist_ok=True, mode=0o700)
        info = self.path.stat()
        if (
            not stat.S_ISDIR(info.st_mode)
            or info.st_uid != os.getuid()
            or info.st_mode & 0o077
        ):
            raise ValueError(
                "Use an owned private instance directory (chmod 700), not a shared project directory."
            )

    @contextmanager
    def lock(self):
        fd = os.open(self.path / ".lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        try:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise ValueError(
                    "Another setup is using this instance directory."
                ) from None
            yield
        finally:
            os.close(fd)

    def write(self, name, data):
        target = self.path / name
        if target.parent != self.path or target.is_symlink():
            raise ValueError(
                "Refusing to write outside the private instance directory or through a symlink."
            )
        temporary = self.path / ("." + name + "." + secrets.token_hex(8))
        fd = os.open(
            temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600
        )
        try:
            with os.fdopen(fd, "w") as handle:
                handle.write(data)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temporary, target)
        finally:
            temporary.unlink(missing_ok=True)

    def json(self, name, value):
        self.write(name, json.dumps(value, indent=2, ensure_ascii=False) + "\n")

    def read(self, name):
        target = self.path / name
        if not target.exists():
            return None
        fd = os.open(target, os.O_RDONLY | os.O_NOFOLLOW)
        with os.fdopen(fd) as handle:
            info = os.fstat(handle.fileno())
            if (
                not stat.S_ISREG(info.st_mode)
                or info.st_uid != os.getuid()
                or info.st_mode & 0o077
            ):
                raise ValueError(
                    "Private instance files must be owned by you and mode 600."
                )
            return json.load(handle)
