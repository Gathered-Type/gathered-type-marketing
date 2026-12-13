#!/usr/bin/env python3
"""Disposable Docker integration checks. No AWS credentials, ports or email sends."""

import argparse
from importlib.resources import files as resource_files
import json
import os
from pathlib import Path
import shlex
import subprocess
import tempfile

from ghost_ses.config import Config
from ghost_ses.private import PrivateFiles
from ghost_ses.render import MYSQL_IMAGE, prepare_bridge, source_archive, render

GHOST = "ghost:6.73.0-alpine@sha256:4195f6c405e40230cd10c0770425cf500c1f542a96e9f6584c11649c150e5a89"
IMAGE = "gathered-type-ses-bridge:0.1.0a1"


def command(*args, input=None):
    result = subprocess.run(args, input=input, text=True, capture_output=True)
    if result.returncode:
        raise RuntimeError(
            "Command failed: "
            + shlex.join(args)
            + "\n"
            + result.stdout[-5000:]
            + "\n"
            + result.stderr[-5000:]
        )
    return result.stdout


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--skip-build", action="store_true")
    parser.add_argument("--source-archive", type=Path)
    args = parser.parse_args()
    project = "gathered-type-ses-bridge-test-" + str(os.getpid())
    with tempfile.TemporaryDirectory() as temporary:
        root = Path(temporary)
        if not args.skip_build:
            files = PrivateFiles(root / "build")
            prepare_bridge(files, source_archive(args.source_archive))
            command("docker", "build", "-t", IMAGE, str(files.path / "bridge"))
        upstream = command(
            "docker",
            "run",
            "--rm",
            "--network",
            "none",
            "--memory",
            "1536m",
            "--cpus",
            "1",
            "-e",
            "DATABASE_URL=mysql://user:pass@127.0.0.1:3306/dummy",
            "--entrypoint",
            "npm",
            IMAGE,
            "run",
            "test:run",
            "--",
            "--reporter=dot",
        )
        print(upstream[-600:])
        print(
            command(
                "docker",
                "run",
                "--rm",
                "-i",
                "--network",
                "none",
                "--entrypoint",
                "node",
                GHOST,
                "-",
                input=resource_files("ghost_ses")
                .joinpath("data", "check-ghost.cjs")
                .read_text(),
            ).strip()
        )
        fixture = {
            "services": {
                "database": {
                    "image": MYSQL_IMAGE,
                    "environment": {
                        "MYSQL_ROOT_PASSWORD": "synthetic-root-password",
                        "MYSQL_DATABASE": "ghost_ses",
                        "MYSQL_USER": "bridge",
                        "MYSQL_PASSWORD": "synthetic-db-password",
                    },
                    "tmpfs": ["/var/lib/mysql:size=1g"],
                    "command": [
                        "--innodb-buffer-pool-size=128M",
                        "--max-connections=40",
                    ],
                    "networks": {"fixture": {"aliases": ["ghost-ses-db"]}},
                    "healthcheck": {
                        "test": [
                            "CMD-SHELL",
                            "MYSQL_PWD=$$MYSQL_ROOT_PASSWORD mysqladmin ping -h 127.0.0.1 --silent",
                        ],
                        "interval": "3s",
                        "timeout": "2s",
                        "retries": 15,
                    },
                    "mem_limit": "512m",
                },
                "bridge": {
                    "image": IMAGE,
                    "depends_on": {"database": {"condition": "service_healthy"}},
                    "environment": {
                        "DATABASE_URL": "mysql://bridge:synthetic-db-password@ghost-ses-db:3306/ghost_ses",
                        "API_KEY": "synthetic-test-api-key",
                        "DASHBOARD_JWT_SECRET": "synthetic-dashboard-secret-over-thirty-two-characters",
                        "SES_REGION": "eu-west-1",
                        "SQS_REGION": "eu-west-1",
                    },
                    "networks": {"fixture": {}},
                    "mem_limit": "768m",
                },
            },
            "networks": {"fixture": {"internal": True}},
        }
        file = root / "runtime.json"
        file.write_text(json.dumps(fixture))
        compose = ["docker", "compose", "-p", project, "-f", str(file)]
        try:
            command(*compose, "up", "-d", "--wait", "--wait-timeout", "90")
            check = """(async()=>{for(const [url,auth,status] of [['/healthcheck',false,200],['/v3/example.com/events',false,401],['/v3/example.com/events?limit=1',true,200]]){const r=await fetch('http://127.0.0.1:3000'+url,{headers:auth?{Authorization:'Basic '+Buffer.from('api:synthetic-test-api-key').toString('base64')}:{}});if(r.status!==status)throw Error(url+' returned '+r.status)}console.log('HTTP health/auth/events passed; AWS network disabled.');})().catch(e=>{console.error(e.message);process.exitCode=1})"""
            print(
                command(*compose, "exec", "-T", "bridge", "node", "-e", check).strip()
            )
            print(
                command(
                    *compose,
                    "exec",
                    "-T",
                    "-e",
                    "runPrismaTests=true",
                    "bridge",
                    "npm",
                    "run",
                    "test:prisma",
                    "--",
                    "--reporter=dot",
                )[-700:]
            )
        finally:
            command(*compose, "down", "--volumes", "--remove-orphans")
        files = PrivateFiles(root / "instance")
        config = Config(
            "eu-west-1", "example.com", "news@example.com", name="News $Letter"
        )
        runtime = {
            "accessKeyId": "AKIATEST000000000000",
            "secretAccessKey": "synthetic-secret",
            "bridgeApiKey": "a" * 64,
            "dashboardSecret": "b" * 96,
            "databasePassword": "c" * 64,
            "databaseRootPassword": "d" * 64,
        }
        outputs = {
            "ConfigurationSet": "synthetic-config",
            "SendQueueUrl": "https://sqs.eu-west-1.amazonaws.com/123456789012/send",
            "EventsQueueUrl": "https://sqs.eu-west-1.amazonaws.com/123456789012/events",
        }
        render(files, config, runtime, outputs)
        for custom in [False, True]:
            base = {
                "services": {
                    "ghost": {
                        "image": GHOST,
                        "environment": {
                            "database__connection__host": "database",
                            "database__connection__password": "synthetic-original-password",
                            "url": "https://example.com",
                            "mail__transport": "SMTP",
                        },
                        "volumes": ["ghost-data:/var/lib/ghost/content"],
                        "labels": {"example.keep": "true"},
                    },
                    "database": {"image": MYSQL_IMAGE},
                },
                "volumes": {"ghost-data": {}},
            }
            if custom:
                for service in base["services"].values():
                    service["networks"] = {"existing": {}}
                base["networks"] = {"existing": {}}
            base_file = root / "base.json"
            base_file.write_text(json.dumps(base))
            compose = [
                "docker",
                "compose",
                "-p",
                project + "-merge",
                "-f",
                str(base_file),
                "-f",
                str(files.path / "ghost.override.yaml"),
            ]
            merged = json.loads(command(*compose, "config", "--format", "json"))
            ghost = merged["services"]["ghost"]
            assert (
                ghost["environment"]["database__connection__password"]
                == "synthetic-original-password"
            )
            assert (
                ghost["environment"]["mail__transport"] == "SES"
                and ghost["labels"]["example.keep"] == "true"
            )
            assert len(ghost["volumes"]) == 1 and {"default", "ghost_ses"} <= set(
                ghost["networks"]
            )
            assert not merged["services"]["ghost-ses-bridge"].get("ports")
            if custom:
                assert "existing" in ghost["networks"]
            try:
                script = "if(process.env.mail__from!=='News $Letter <news@example.com>')throw Error('Dollar escaping failed');console.log('Runtime sender preserved.');"
                command(
                    *compose,
                    "run",
                    "--rm",
                    "--no-deps",
                    "--entrypoint",
                    "node",
                    "ghost",
                    "-e",
                    script,
                )
            finally:
                command(*compose, "down", "--volumes", "--remove-orphans")
        print(
            json.dumps(
                {
                    "composeMerge": "passed",
                    "defaultAndCustomNetworks": "preserved",
                    "runtimeSenderEscaping": "passed",
                    "emailsSent": 0,
                }
            )
        )


if __name__ == "__main__":
    main()
