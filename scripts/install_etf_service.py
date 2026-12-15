"""Install or update the independent Mac collector. No credentials in service files."""

import argparse
import os
import plistlib
import shutil
import subprocess
from pathlib import Path


def install(archive_only=False):
    os.umask(0o077)
    gh = shutil.which("gh")
    if (
        not gh
        or subprocess.check_output(
            [gh, "api", "repos/Chencharl/Trade_bo", "--jq", ".permissions.push"]
        ).strip()
        != b"true"
    ):
        raise SystemExit("TradeBo repository write permission is required")
    base = Path.home() / "Library/Application Support/TradeBo/minute-service"
    python = base / "venv/bin/python"
    root = Path(__file__).resolve().parents[1]
    if not python.is_file():
        subprocess.run(
            ["uv", "venv", "--python", "3.12", str(base / "venv")], check=True
        )
    subprocess.run(
        [
            "uv",
            "pip",
            "install",
            "--python",
            str(python),
            "-r",
            str(root / "scripts/requirements-forward.txt"),
        ],
        check=True,
    )
    for p in [base, base / "state", base / "app"]:
        p.mkdir(parents=True, exist_ok=True, mode=0o700)
        p.chmod(0o700)
    paths = [
        "research/" + s + ".json"
        for s in (
            "etf-minute-forward",
            "etf-session-health",
            "spy-forward-seed",
            "vti-forward-seed",
        )
    ]
    paths += ["public/research/spy-model.json"]
    paths += subprocess.check_output(
        ["git", "-C", str(root), "ls-files", "scripts/*.py"], text=True
    ).splitlines()
    for filename in paths:
        path = base / "app" / filename
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        shutil.copyfile(root / filename, tmp)
        tmp.replace(path)
    subprocess.run(
        [
            str(python),
            "-B",
            "-c",
            "import etf_service,etf_archive; from spy_forward import locked_inputs,PROTOCOLS; [locked_inputs(p) for p in PROTOCOLS.values()]",
        ],
        cwd=base / "app/scripts",
        check=True,
    )
    for task, interval, options in (
        ("service", 60, ["--role", "primary"]),
        ("archive", 300, []),
    ):
        if archive_only and task == "service":
            continue
        label = "com.tradebo.minute-" + task
        target = Path.home() / "Library/LaunchAgents" / (label + ".plist")
        target.parent.mkdir(exist_ok=True)
        cfg = dict(
            Label=label,
            ProgramArguments=[
                str(python),
                "-B",
                str(base / "app/scripts" / ("etf_" + task + ".py")),
                str(base / "state"),
                *options,
            ],
            StartInterval=interval,
            RunAtLoad=True,
            EnvironmentVariables=dict(
                PATH=str(Path(gh).parent) + ":/usr/bin:/bin", GH_PROMPT_DISABLED="1"
            ),
            StandardOutPath=str(base / (task + ".log")),
            StandardErrorPath=str(base / (task + "-errors.log")),
        )
        target.write_bytes(plistlib.dumps(cfg))
        target.chmod(0o600)
        domain = f"gui/{os.getuid()}"
        subprocess.run(
            ["launchctl", "bootout", domain + "/" + label], capture_output=True
        )
        subprocess.run(["launchctl", "bootstrap", domain, str(target)], check=True)
        print("Installed", label)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--archive-only",
        action="store_true",
        help="Keep the live collector running during a review update",
    )
    install(parser.parse_args().archive_only)
