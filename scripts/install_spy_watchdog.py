"""Install the independent receipt check in the signed-in Mac user's launchd session."""

import os
import plistlib
import shutil
import subprocess
from pathlib import Path


def main():
    name = "com.tradebo.spy-forward-watch"
    base = Path.home() / "Library/Application Support/TradeBo/forward-watch"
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
    script = base / "spy_forward_ops.py"
    tmp = base / "install.tmp"
    shutil.copyfile(Path(__file__).with_name(script.name), tmp)
    tmp.chmod(0o600)
    tmp.replace(script)
    unit = dict(
        Label=name,
        ProgramArguments=[
            "/usr/bin/python3",
            str(script),
            "watch",
            str(base / "status.json"),
        ],
        StartInterval=300,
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
    print("Installed the five-minute receipt check for the current Mac login.")


if __name__ == "__main__":
    main()
