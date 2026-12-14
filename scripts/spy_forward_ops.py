"""Watch public SPY receipts, dispatch the fixed workflow and report missing receipts."""

import argparse
import base64
import json
import os
import subprocess
import sys
import time
from datetime import datetime, timedelta, timezone
from http.client import HTTPException
from pathlib import Path
from xml.etree.ElementTree import ParseError
from zipfile import BadZipFile
from zoneinfo import ZoneInfo

REPO = "Chencharl/Trade_bo"
WORKFLOW = "spy-forward.yml"
NY = ZoneInfo("America/New_York")
UTC = timezone.utc


def gh(*args, payload=None, timeout=45):
    # Never pass tokens on the command line or relay gh's response bodies to logs.
    return subprocess.run(
        ["gh", *args],
        input=json.dumps(payload) if payload is not None else None,
        capture_output=True,
        check=True,
        timeout=timeout,
        text=True,
    ).stdout


LEDGERS = {"SPY": "ledger.json", "VTI": "vti.json"}


def request_worker(workflow, now, *, api=gh, handoff=False, cooldown=0):
    runs = json.loads(
        api(
            "run",
            "list",
            "--repo",
            REPO,
            "--branch",
            "main",
            "--workflow",
            workflow,
            "--limit",
            "12",
            "--json",
            "status,createdAt",
        )
    )
    active = [r for r in runs if r["status"] != "completed"]
    if active and not (
        handoff
        and len(active) == 1
        and active[0]["status"] == "in_progress"
        and now - datetime.fromisoformat(active[0]["createdAt"])
        >= 200 * timedelta(minutes=1)
    ):
        return
    if cooldown and any(
        now - datetime.fromisoformat(r["createdAt"]) < timedelta(minutes=cooldown)
        for r in runs
    ):
        return
    api("workflow", "run", workflow, "--repo", REPO, "--ref", "main")
    print(f"Requested {workflow} at {now.isoformat()}.", flush=True)


def read_public(symbol="SPY", *, timeout=45):
    data = gh(
        "api",
        f"repos/{REPO}/contents/{LEDGERS[symbol]}?ref=forward-data",
        "--jq",
        ".content",
        timeout=timeout,
    )
    report = json.loads(base64.b64decode(data))
    if report["protocol"]["version"] != symbol.lower() + "-forward-1":
        raise ValueError("Unexpected protocol")
    return report


def incidents(report, now, failed=False):
    events = report["events"]
    result = {
        (
            e["date"],
            "close",
            "missed",
        ): "The close was first collected after midnight ET. The active portfolios carried their prior positions."
        for e in events
        if e["phase"] == "close" and e["signal"] is None
    }
    due = datetime.fromisoformat(report["nextObservation"])
    if now >= due + timedelta(minutes=30) or (failed and now >= due):
        phase = "open" if not events or events[-1]["phase"] == "close" else "close"
        result[due.astimezone(NY).date().isoformat(), phase, "overdue"] = (
            "The expected receipt was still absent when this alert was issued. The collector will retry."
        )
    return result


def bot_issues(*, details=False):
    # The REST creator filter can omit App-authored issues. The issue connection
    # enumerates both open and closed issues directly, without the search index.
    query = """query($endCursor:String) {
      repository(owner:"Chencharl",name:"Trade_bo"){
        issues(first:100,after:$endCursor,orderBy:{field:CREATED_AT,direction:DESC}){
          nodes{title DETAILS author{login __typename}} pageInfo{hasNextPage endCursor}
        }
      }
    }"""
    query = query.replace("DETAILS", "number body" if details else "")
    pages = json.loads(
        gh("api", "graphql", "--paginate", "--slurp", "-f", "query=" + query)
    )
    return [
        issue
        for page in pages
        for issue in page["data"]["repository"]["issues"]["nodes"]
        if issue["author"] == {"login": "github-actions", "__typename": "Bot"}
    ]


def bot_issue_titles():
    return {issue["title"] for issue in bot_issues()}


def notify(report, now, failed=False, symbol="SPY"):
    items = incidents(report, now, failed)
    if not items:
        return
    known = bot_issue_titles()
    for (day, phase, kind), reason in items.items():
        title = f"{symbol} collection {kind} · {day} {phase}"
        if title in known:
            continue
        body = (
            reason
            + "\n\nDetected at "
            + now.isoformat(timespec="seconds")
            + ". See the [public ledger](https://github.com/"
            + REPO
            + "/commits/forward-data/) and the [updater](https://github.com/"
            + REPO
            + "/actions/workflows/"
            + WORKFLOW
            + ")."
        )
        gh(
            "api",
            "--method",
            "POST",
            f"repos/{REPO}/issues",
            "--input",
            "-",
            payload=dict(title=title, body=body, assignees=["Chencharl"]),
        )
        print("Issued receipt alert for", day, phase)


def collect(path, probe=False, symbol="SPY"):
    from spy_forward import run

    for attempt, delay in enumerate((0, 20, 60), start=1):
        if delay:
            time.sleep(delay)
        try:
            # Re-evaluate the exchange clock and re-read the previous atomic file.
            run(path, probe, symbol=symbol)
            return
        except (
            OSError,
            ValueError,
            KeyError,
            IndexError,
            TypeError,
            EOFError,
            HTTPException,
            BadZipFile,
            ParseError,
            AssertionError,
            ArithmeticError,
        ) as error:
            print(
                "Collection attempt",
                attempt,
                "failed:",
                type(error).__name__,
                flush=True,
            )
    raise RuntimeError("Collector exhausted its three attempts")


def watch(report, now, state, dispatch):
    due = datetime.fromisoformat(report["nextObservation"])
    if now < due + timedelta(minutes=3):
        return "waiting"
    key = report["nextObservation"]
    if state.get("due") == key and now.timestamp() - state.get("dispatch", 0) < 900:
        return "retry pending"
    dispatch()
    state.update(due=key, dispatch=now.timestamp())
    return "dispatched"


def save_state(file, state):
    tmp = file.with_suffix(".tmp")
    tmp.write_text(json.dumps(state))
    os.chmod(tmp, 0o600)
    tmp.replace(file)


def desktop_notice(message):
    # Both messages are constants; OS notifications never include provider responses.
    subprocess.run(
        [
            "/usr/bin/osascript",
            "-e",
            'on run argv\ndisplay notification (item 1 of argv) with title "TradeBo"\nend run',
            message,
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        timeout=10,
        check=False,
    )


def watchdog(file):
    now = datetime.now(UTC)
    state = json.loads(file.read_text()) if file.exists() else {}
    try:
        reports = []
        for symbol in LEDGERS:
            try:
                reports.append(read_public(symbol))
            except (OSError, subprocess.SubprocessError, ValueError, KeyError):
                continue
        if not reports:
            raise ValueError("No readable public receipt")
        report = min(reports, key=lambda r: r["nextObservation"])
        due = datetime.fromisoformat(report["nextObservation"])
        status = watch(
            report,
            now,
            state,
            lambda: gh("workflow", "run", WORKFLOW, "--repo", REPO, "--ref", "main"),
        )
        if (
            now >= due + timedelta(minutes=30)
            and state.get("notice") != due.isoformat()
        ):
            desktop_notice("An ETF receipt is overdue. Check the forward ledger.")
            state["notice"] = due.isoformat()
        state.pop("failureAt", None)
    except (OSError, subprocess.SubprocessError, ValueError, KeyError) as error:
        if now.timestamp() - state.get("failureAt", 0) >= 3600:
            desktop_notice(
                "The ETF backup collector could not reach GitHub. Check network and gh sign-in."
            )
            state["failureAt"] = now.timestamp()
        save_state(file, state)
        raise RuntimeError("Backup check failed: " + type(error).__name__) from None
    state["checkedAt"] = now.isoformat(timespec="seconds")
    state["status"] = status
    save_state(file, state)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    cmd = parser.add_subparsers(dest="cmd", required=True)
    c = cmd.add_parser("collect")
    c.add_argument("ledger", type=Path)
    c.add_argument("--probe", action="store_true")
    c.add_argument("--symbol", choices=LEDGERS, default="SPY")
    n = cmd.add_parser("notify")
    n.add_argument("--symbol", choices=LEDGERS, default="SPY")
    n.add_argument("--failed", action="store_true")
    w = cmd.add_parser("watch")
    w.add_argument("state", type=Path)
    args = parser.parse_args()
    try:
        if args.cmd == "collect":
            collect(args.ledger, args.probe, args.symbol)
        elif args.cmd == "notify":
            notify(
                read_public(args.symbol), datetime.now(UTC), args.failed, args.symbol
            )
        else:
            watchdog(args.state)
    except Exception as error:
        sys.exit("SPY operation failed (" + type(error).__name__ + ").")
