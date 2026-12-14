"""Independent Mac timer for missing five-minute GitHub collection jobs."""

import base64
import json
import subprocess
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

from spy_forward_ops import NY, REPO, desktop_notice, gh, save_state, request_worker

UTC = timezone.utc
STEP = timedelta(minutes=5)


def read(name):
    try:
        raw = gh(
            "api", f"repos/{REPO}/contents/{name}?ref=forward-data", "--jq", ".content"
        )
    except subprocess.CalledProcessError as error:
        if "HTTP 404" in (error.stderr or ""):
            return None
        raise
    return json.loads(base64.b64decode(raw))


def dispatch(due):
    # Give an already running collector time to publish before another timer
    # dispatches the same window. The later check can retry a stalled run.
    runs = json.loads(
        gh(
            "run",
            "list",
            "--workflow",
            "etf-intraday.yml",
            "--repo",
            REPO,
            "--limit",
            "6",
            "--json",
            "status,createdAt",
        )
    )
    threshold = max(due, datetime.now(UTC) - timedelta(seconds=80))
    if any(
        r["status"] in ("queued", "in_progress", "waiting", "requested", "pending")
        and datetime.fromisoformat(r["createdAt"].replace("Z", "+00:00")) >= threshold
        for r in runs
    ):
        return
    gh(
        "workflow",
        "run",
        "etf-intraday.yml",
        "--repo",
        REPO,
        "--ref",
        "main",
        "-f",
        "slot=" + due.isoformat(timespec="seconds"),
    )


def calendar_bounds(load, day):
    data = load("stress.json")
    if not data or data["version"] != "etf-stress-1":
        raise ValueError("Exchange calendar unavailable")
    bounds = dict(zip(data["days"], zip(data["opens"], data["closes"])))
    if day not in bounds and data["asOf"] == day:
        return None
    if day not in bounds and not (data["asOf"] < day < data["days"][-1]):
        raise ValueError("Exchange calendar needs refresh")
    return bounds.get(day)


def watch(now, state, load=read, submit=dispatch, notice=desktop_notice, first_wait=60):
    local = now.astimezone(NY)
    if local.weekday() >= 5 or not 570 <= local.hour * 60 + local.minute < 980:
        return
    day = local.date().isoformat()
    if state.get("day") != day:
        state.update(
            day=day, session=calendar_bounds(load, day), sent={}, noticed=False
        )
    if not state["session"]:
        return
    start, end = map(datetime.fromisoformat, state["session"])
    first = start + timedelta(minutes=2)
    if now < first + timedelta(seconds=first_wait) or now >= end + timedelta(
        minutes=15
    ):
        return
    # The final check can recover the last bucket on a shortened trading day too.
    final = now >= end
    due = first + ((min(now, end - timedelta(seconds=1)) - first) // STEP) * STEP
    key = due.isoformat(timespec="seconds")
    age = (now - due).total_seconds()
    attempt = "final" if final else "retry" if age >= 180 else "first"
    if not final and age < first_wait:
        return
    tag = key + "-" + attempt
    if tag in state["sent"]:
        return
    missing = False
    overdue = []
    final_checked = True
    for symbol in ("SPY", "VTI"):
        record = load(f"sampling/{symbol.lower()}/{day}.json")
        if record and (record["version"], record["symbol"], record["day"]) != (
            "etf-sampling-1",
            symbol,
            day,
        ):
            raise ValueError("Unexpected sampling ledger")
        polls = record["polls"] if record else {}
        final_checked &= bool(
            record
            and record.get("checkedThrough")
            and datetime.fromisoformat(record["checkedThrough"]) >= end
        )
        missing |= not any(p["fresh"] for p in polls.get(key, []))
        prior = due if final else due - STEP
        if prior >= first and not any(
            p["fresh"] for p in polls.get(prior.isoformat(timespec="seconds"), [])
        ):
            overdue.append(symbol)
    if overdue and not state["noticed"]:
        notice(
            "No published five-minute receipt for "
            + ", ".join(overdue)
            + ". Check the session monitor."
        )
        state["noticed"] = True
    if (final and not final_checked) or (not final and missing):
        submit(due)
    state["sent"][tag] = True


def main(path):
    now = datetime.now(UTC)
    state = json.loads(path.read_text()) if path.exists() else {}
    before = json.dumps(state, sort_keys=True)
    try:
        watch(now, state)
    except (subprocess.SubprocessError, OSError, ValueError, KeyError) as exc:
        if now.timestamp() - state.get("errorNotice", 0) > 3600:
            desktop_notice(
                "The intraday backup check could not read its calendar or reach GitHub."
            )
            state["errorNotice"] = now.timestamp()
        save_state(path, state)
        raise RuntimeError("Backup check failed: " + type(exc).__name__) from None
    # A sent marker is durable even after the next launchd invocation.
    if json.dumps(state, sort_keys=True) != before:
        save_state(path, state)


def cloud_clock(
    load=read,
    submit=dispatch,
    clock=lambda: datetime.now(UTC),
    sleep=time.sleep,
    budget=timedelta(minutes=215),
):
    # Two bounded shifts on hosted runners cover a regular session. The next
    # shift re-reads the exchange bells, including daylight saving and half days.
    started = clock()
    local = started.astimezone(NY)
    if local.weekday() >= 5 or not 550 <= local.hour * 60 + local.minute < 970:
        return
    day = local.date().isoformat()
    for attempt in range(3):
        try:
            session = calendar_bounds(load, day)
            break
        except (OSError, subprocess.SubprocessError, ValueError, KeyError):
            if attempt == 2:
                raise
            sleep(15)
    if not session:
        return
    opening, closing = map(datetime.fromisoformat, session)
    if started < opening - timedelta(minutes=20) or started >= closing + timedelta(
        minutes=10
    ):
        return
    stop = min(closing + timedelta(minutes=10), started + budget)
    state = dict(day=day, session=session, sent={}, noticed=False)
    # A five-minute window is already too late for the first price. Check
    # the separate writer before the open and retry if the dispatch fails.
    next_check = started
    while (now := clock()) < stop:
        if next_check <= now < opening + timedelta(minutes=2):
            next_check = now + timedelta(minutes=4)
            try:
                request_worker("etf-minute-forward.yml", now, cooldown=2)
            except (OSError, subprocess.SubprocessError, ValueError, KeyError) as exc:
                print("Pre-open check will retry:", type(exc).__name__, flush=True)
        try:
            watch(now, state, load, submit, lambda _: None, first_wait=35)
        except (OSError, subprocess.SubprocessError, ValueError, KeyError) as exc:
            print("Cloud receipt check will retry:", type(exc).__name__, flush=True)
        if now >= closing and any(k.endswith("-final") for k in state["sent"]):
            break
        sleep(min(25, max(0, (stop - clock()).total_seconds())))


if __name__ == "__main__":
    if sys.argv[1:] == ["--cloud"]:
        cloud_clock()
    else:
        main(Path(sys.argv[1]))
