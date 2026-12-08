"""Install the independent receipt check in the signed-in Mac user's launchd session."""

import argparse
import os
import plistlib
import shutil
import subprocess
from pathlib import Path


def main(intraday=False):
    job = "intraday-watch" if intraday else "forward-watch"
    name = "com.tradebo.intraday-watch" if intraday else "com.tradebo.spy-forward-watch"
    base = Path.home() / "Library/Application Support/TradeBo" / job
    plist = Path.home() / "Library/LaunchAgents" / (name + ".plist")
    gh = shutil.which("gh")
    if not gh:
        raise SystemExit("Install and sign in with GitHub CLI first")
    can_push = subprocess.run(
        [gh, "api", "repos/Chencharl/Trade_bo", "--jq", ".permissions.push"],
        check=True,
        capture_output=True,
    ).stdout.strip()
    if can_push != b"true":
        raise SystemExit("The signed-in user needs workflow dispatch access")
    base.mkdir(parents=True, exist_ok=True, mode=0o700)
    base.chmod(0o700)
    plist.parent.mkdir(parents=True, exist_ok=True)
    for filename in (
        ["spy_forward_ops.py", "intraday_watch.py"]
        if intraday
        else ["spy_forward_ops.py"]
    ):
        tmp = base / "install.tmp"
        shutil.copyfile(Path(__file__).with_name(filename), tmp)
        tmp.chmod(0o600)
        tmp.replace(base / filename)
    arguments = (
        [str(base / "intraday_watch.py")]
        if intraday
        else [str(base / "spy_forward_ops.py"), "watch"]
    )
    unit = dict(
        Label=name,
        ProgramArguments=[
            "/usr/bin/python3",
            *arguments,
            str(base / "status.json"),
        ],
        StartInterval=60 if intraday else 300,
        RunAtLoad=True,
        EnvironmentVariables={
            "PATH": str(Path(gh).parent) + ":/usr/bin:/bin",
            "GH_PROMPT_DISABLED": "1",
        },
        StandardErrorPath=str(base / "errors.log"),
    )
    plist.write_bytes(plistlib.dumps(unit))
    plist.chmod(0o600)
    domain = "gui/" + str(os.getuid())
    subprocess.run(["launchctl", "bootout", domain + "/" + name], capture_output=True)
    subprocess.run(["launchctl", "bootstrap", domain, str(plist)], check=True)
    print("Installed", name, "for the current Mac login.")


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--intraday", action="store_true")
    main(p.parse_args().intraday)
