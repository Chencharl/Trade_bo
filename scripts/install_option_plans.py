"""Install a private login service for TradeBo option alerts, independent of the ETF trial."""

import argparse
import os
import plistlib
import shutil
import subprocess
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BASE = Path.home() / "Library/Application Support/TradeBo/option-plans"
LABEL = "com.tradebo.option-plans"
PLIST = Path.home() / "Library/LaunchAgents" / (LABEL + ".plist")
DOMAIN = f"gui/{os.getuid()}"


def unload():
    subprocess.run(
        ["launchctl", "bootout", DOMAIN + "/" + LABEL], capture_output=True, check=False
    )


def restart():
    # macOS can acknowledge bootout before the old label has been released.
    unload()
    for delay in (0.25, 0.5, 1, 2, 4):
        time.sleep(delay)
        result = subprocess.run(
            ["launchctl", "bootstrap", DOMAIN, str(PLIST)],
            capture_output=True,
            check=False,
        )
        if result.returncode == 0:
            return
        if result.returncode != 5:
            break
    raise SystemExit(
        f"Could not start the TradeBo agent (launchctl {result.returncode}). Check its plist with plutil -lint and retry."
    )


def install():
    os.umask(0o077)
    BASE.mkdir(mode=0o700, parents=True, exist_ok=True)
    if not (ROOT / "dist/index.html").is_file():
        raise SystemExit("Build the web app with npm run build first.")
    python = BASE / "venv/bin/python"
    if not python.is_file():
        subprocess.run(
            ["uv", "venv", "--python", "3.12", str(BASE / "venv")], check=True
        )
    subprocess.run(
        [
            "uv",
            "pip",
            "install",
            "--python",
            str(python),
            "numpy==1.26.4",
            "pandas==2.2.3",
            "exchange-calendars==4.11.2",
            "yfinance==1.9.0",
        ],
        check=True,
    )
    package = BASE / "app"
    scripts = package / "scripts"
    scripts.mkdir(parents=True, exist_ok=True)
    for name in (
        "option_plans.py",
        "option_server.py",
        "option_chain.py",
        "option_forward.py",
    ):
        shutil.copyfile(ROOT / "scripts" / name, scripts / name)
    shutil.copytree(ROOT / "dist", package / "dist", dirs_exist_ok=True)
    subprocess.run(
        [
            str(python),
            "-B",
            "-E",
            "-s",
            "-c",
            "import yfinance, option_server, option_plans as p; p.timing(p.datetime.now(p.UTC))",
        ],
        cwd=scripts,
        check=True,
    )
    cfg = dict(
        Label=LABEL,
        ProgramArguments=[
            str(python),
            "-B",
            "-E",
            "-s",
            "-u",
            str(scripts / "option_server.py"),
        ],
        WorkingDirectory=str(package),
        KeepAlive=True,
        RunAtLoad=True,
        ThrottleInterval=30,
        StandardOutPath=str(BASE / "status.log"),
        StandardErrorPath=str(BASE / "errors.log"),
    )
    PLIST.parent.mkdir(parents=True, exist_ok=True)
    PLIST.write_bytes(plistlib.dumps(cfg))
    PLIST.chmod(0o600)
    restart()
    print("http://127.0.0.1:8786/#lab-options")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--remove", action="store_true", help="Stop login service. Keep saved plans."
    )
    if parser.parse_args().remove:
        unload()
        PLIST.unlink(missing_ok=True)
    else:
        install()
