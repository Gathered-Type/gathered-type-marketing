"""Validate public inputs before touching AWS or creating private files."""

from dataclasses import asdict, dataclass
import hashlib
import re

DOMAIN = re.compile(
    r"(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$"
)
EMAIL = re.compile(r"[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@([a-z0-9.-]+)$")


@dataclass(frozen=True)
class Config:
    region: str
    domain: str
    sender: str
    name: str = "Newsletter"
    stack: str = ""
    ghost_service: str = "ghost"

    def __post_init__(self):
        if not re.fullmatch(
            r"[a-z]{2}(?:-[a-z]+)+-\d", self.region
        ) or self.region.startswith(("cn-", "us-gov-")):
            raise ValueError(
                "Use a supported commercial AWS SES region, such as eu-west-1."
            )
        if not DOMAIN.fullmatch(self.domain):
            raise ValueError(
                "Domain must be a lowercase DNS domain, without a URL or path."
            )
        match = EMAIL.fullmatch(self.sender)
        if (
            not match
            or not (match[1] == self.domain or match[1].endswith("." + self.domain))
            or len(self.sender) > 254
        ):
            raise ValueError(
                "Sender must be an email address under the selected SES domain identity."
            )
        if (
            not self.name
            or len(self.name) > 100
            or any(ord(c) < 32 or ord(c) == 127 for c in self.name)
        ):
            raise ValueError(
                "Sender name must contain 1–100 characters without control characters."
            )
        if not self.stack:
            object.__setattr__(
                self,
                "stack",
                "ghost-ses-" + hashlib.sha256(self.domain.encode()).hexdigest()[:10],
            )
        if not re.fullmatch(r"[a-z][a-z0-9-]{0,30}[a-z0-9]", self.stack):
            raise ValueError(
                "Stack name must be 2–32 lowercase letters, numbers or hyphens, starting with a letter."
            )
        if not re.fullmatch(
            r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}", self.ghost_service
        ) or self.ghost_service in ("ghost-ses-bridge", "ghost-ses-db"):
            raise ValueError(
                "Choose the existing Ghost service name, distinct from the kit's bridge/database services."
            )

    def public(self):
        return asdict(self)
