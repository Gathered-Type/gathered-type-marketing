"""Produce private configuration, preserving unrelated Ghost deployment settings."""

from email.utils import formataddr
import hashlib
from importlib.resources import files as resource_files
import math
from pathlib import Path
import urllib.request

SOURCE_COMMIT = "8b4e787743d995a62f99dacf8ed4a2f71e113c8d"
SOURCE_SHA256 = "f6197262ac15f9dd3adc099efea42bdc07a98d6c35cc44a2a941e28bbd139400"
SOURCE_URL = (
    "https://codeload.github.com/jcastro/mailgun-ses-proxy/tar.gz/" + SOURCE_COMMIT
)
MYSQL_IMAGE = (
    "mysql:8.4.13.1@sha256:32e5836cf9530d670b55a27114f647c7d6bca27efacb87b47f83b41e7362c378"
)


def source_archive(cached=None):
    if cached:
        data = Path(cached).read_bytes()
    else:
        with urllib.request.urlopen(SOURCE_URL, timeout=45) as response:
            data = response.read(25 * 1024 * 1024 + 1)
    if (
        len(data) > 25 * 1024 * 1024
        or hashlib.sha256(data).hexdigest() != SOURCE_SHA256
    ):
        raise ValueError(
            "Proxy source checksum failed. No source was installed; review upstream before changing the pinned hash."
        )
    return data


def prepare_bridge(files, archive):
    destination = files.path / "bridge"
    if destination.is_symlink():
        raise ValueError("Bridge build directory must not be a symlink.")
    destination.mkdir(exist_ok=True, mode=0o700)
    for name in ("Dockerfile", "strip-message-id.mjs", "NOTICE"):
        target = destination / name
        if target.is_symlink():
            raise ValueError("Refusing a symlink in the bridge build context.")
        target.write_bytes(
            resource_files("ghost_ses").joinpath("data", name).read_bytes()
        )
    target = destination / "source.tar.gz"
    if target.is_symlink():
        raise ValueError("Refusing a symlink in the bridge source path.")
    target.write_bytes(archive)


def compose_escape(value):
    # Compose interpolates dollar signs even in a JSON-formatted YAML file.
    return str(value).replace("$", "$$")


def render(files, config, runtime, outputs, max_rate=1):
    from_address = formataddr((config.name, config.sender))
    mail = {
        "transport": "SES",
        "from": from_address,
        "options": {
            "region": config.region,
            "accessKeyId": runtime["accessKeyId"],
            "secretAccessKey": runtime["secretAccessKey"],
        },
    }
    bulk = {
        "mailgun": {
            "baseUrl": "http://ghost-ses-bridge:3000/v3",
            "apiKey": runtime["bridgeApiKey"],
            "domain": config.domain,
        }
    }
    fragment = {"mail": mail, "bulkEmail": bulk}
    ghost_env = {
        "mail__transport": "SES",
        "mail__from": from_address,
        "mail__options__region": config.region,
        "mail__options__accessKeyId": runtime["accessKeyId"],
        "mail__options__secretAccessKey": runtime["secretAccessKey"],
        "bulkEmail__mailgun__baseUrl": bulk["mailgun"]["baseUrl"],
        "bulkEmail__mailgun__apiKey": runtime["bridgeApiKey"],
        "bulkEmail__mailgun__domain": config.domain,
    }
    rate = min(10, float(max_rate) * 0.8)
    if not math.isfinite(rate) or rate <= 0:
        raise ValueError(
            "SES must report a positive sending rate before rendering worker configuration."
        )
    bridge_env = {
        "NODE_ENV": "production",
        "PORT": "3000",
        "API_KEY": runtime["bridgeApiKey"],
        "DASHBOARD_JWT_SECRET": runtime["dashboardSecret"],
        "DATABASE_URL": f"mysql://bridge:{runtime['databasePassword']}@ghost-ses-db:3306/ghost_ses",
        "AWS_ACCESS_KEY_ID": runtime["accessKeyId"],
        "AWS_SECRET_ACCESS_KEY": runtime["secretAccessKey"],
        "AWS_SESSION_TOKEN": "",
        "SES_REGION": config.region,
        "SES_TRANSACTIONAL_REGION": config.region,
        "SQS_REGION": config.region,
        "NEWSLETTER_CONFIGURATION_SET_NAME": outputs["ConfigurationSet"],
        "NEWSLETTER_QUEUE": outputs["SendQueueUrl"],
        "NEWSLETTER_NOTIFICATION_QUEUE": outputs["EventsQueueUrl"],
        "RATE_LIMIT": str(rate),
        "MAX_CONCURRENT": "1",
        "SES_BULK_SEND_ENABLED": "true",
        "SES_BULK_SEND_SIZE": str(min(10, max(1, int(rate)))),
        "SYSTEM_FROM_ADDRESS": from_address,
        "PERSIST_NEWSLETTER_FORMATTED_CONTENTS": "false",
        "NEWSLETTER_VISIBILITY_TIMEOUT": "3600",
    }
    services = {
        "ghost-ses-db": {
            "image": MYSQL_IMAGE,
            "restart": "unless-stopped",
            "command": ["--innodb-buffer-pool-size=128M", "--max-connections=80"],
            "environment": {
                "MYSQL_DATABASE": "ghost_ses",
                "MYSQL_USER": "bridge",
                "MYSQL_PASSWORD": runtime["databasePassword"],
                "MYSQL_ROOT_PASSWORD": runtime["databaseRootPassword"],
            },
            "volumes": ["ghost-ses-data:/var/lib/mysql"],
            "networks": {"ghost_ses": {}},
            "healthcheck": {
                "test": [
                    "CMD-SHELL",
                    "MYSQL_PWD=$$MYSQL_ROOT_PASSWORD mysqladmin ping -h 127.0.0.1 --silent",
                ],
                "interval": "10s",
                "timeout": "5s",
                "retries": 20,
            },
            "labels": {"traefik.enable": "false"},
            "mem_limit": "768m",
        },
        "ghost-ses-bridge": {
            "image": "gathered-type-ses-bridge:0.1.0a1",
            "build": {
                "context": str(files.path / "bridge"),
                "dockerfile": "Dockerfile",
            },
            "restart": "unless-stopped",
            "depends_on": {"ghost-ses-db": {"condition": "service_healthy"}},
            "environment": {
                key: compose_escape(value) for key, value in bridge_env.items()
            },
            "networks": {"ghost_ses": {}},
            "expose": ["3000"],
            "labels": {"traefik.enable": "false"},
            "mem_limit": "768m",
        },
        config.ghost_service: {
            "environment": {
                key: compose_escape(value) for key, value in ghost_env.items()
            },
            # Keep Compose's implicit default network as well as any explicit
            # networks merged from the existing base file. The bridge is private.
            "networks": {"default": {}, "ghost_ses": {}},
        },
    }
    files.json(
        "ghost.override.yaml",
        {
            "services": services,
            "volumes": {"ghost-ses-data": {}},
            "networks": {"default": {}, "ghost_ses": {}},
        },
    )
    files.json("ghost.config.private.json", fragment)
    files.json("ghost.env.private.json", ghost_env)
    files.json("resources.json", outputs)
    return fragment
