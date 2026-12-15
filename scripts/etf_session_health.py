"""Five fixed full-session checks, including minutes before the model is eligible."""

import argparse
import json
import math
import re
import time
from datetime import datetime
from pathlib import Path
from statistics import median

from etf_minute_forward import MINUTE, NY, SYMBOLS, UTC, calendar, load, summarize
from etf_stress import encoded
from etf_store import audit_limit
from spy_forward import ROOT, PROTOCOLS, iso
from spy_forward_ops import LEDGERS, REPO, bot_issues, gh
from spy_forward_publish import publish_snapshot

PLAN = json.loads((ROOT / "research/etf-session-health.json").read_bytes())
FILE = "session-health.json"


def full_sessions(cal, after, count):
    days = []
    day = cal.date_to_session(after, direction="previous")
    while len(days) < count:
        day = cal.next_session(day)
        if cal.session_close(day) - cal.session_open(day) == PLAN["minutes"] * MINUTE:
            days.append(day.date().isoformat())
    return days


def summarize_fund(fund, opening, closing, through, receipt):
    # Slots are intervals [t, t+1m). Source receipts are keyed by the right edge.
    expected = (through - opening) // MINUTE
    points = {}
    scored = set()
    for key in ("bars", "priceOnly"):
        for p in fund.get(key, []):
            at = datetime.fromisoformat(p["at"])
            received = datetime.fromisoformat(p["observedAt"])
            if not (
                opening < at <= closing
                and at.second == at.microsecond == 0
                and at <= received < at + MINUTE
                and at not in points
                and math.isfinite(p["price"])
                and p["price"] > 0
                and re.fullmatch("[0-9a-f]{64}", p["digest"])
            ):
                raise ValueError("Invalid or duplicate minute receipt")
            if key == "bars":
                if not (
                    receipt
                    and fund["seen"]
                    and receipt <= datetime.fromisoformat(fund["seen"]) <= at < closing
                    and 0 <= p["score"] <= 1
                ):
                    raise ValueError("Unverified scored close")
                scored.add(at)
            points[at] = (received - at).total_seconds()
    longest = run = 0
    gap = None
    gaps = []
    delays = []
    warning_due = warning_count = 0
    for i in range(1, expected + 1):
        at = opening + i * MINUTE
        if receipt and receipt <= at < closing:
            warning_due += 1
            warning_count += int(at in scored)
        if at in points:
            delays.append(points[at])
            run = 0
        else:
            run += 1
            if run == 1:
                gaps.append([i - 1, 0])
            gaps[-1][1] = run
            if run > longest:
                longest = run
                gap = dict(start=iso(at - run * MINUTE), end=iso(at), minutes=run)
    delays.sort()
    p95 = delays[math.ceil(len(delays) * 0.95) - 1] if delays else None
    flags = []
    if longest:
        flags.append("missing")
    if p95 is not None and p95 >= PLAN["slowP95Seconds"]:
        flags.append("slow")
    deadline = opening + PLAN["openGraceMinutes"] * MINUTE
    if (receipt and receipt > deadline) or (not receipt and through >= deadline):
        flags.append("lateOpen")
    if warning_count < warning_due:
        flags.append("warningGap")
    return dict(
        timely=len(delays),
        median=median(delays) if delays else None,
        p95=p95,
        gap=gap,
        gaps=gaps,
        receipt=iso(receipt) if receipt else None,
        scored=warning_count,
        eligible=warning_due,
        flags=flags,
    )


def review(book, reports, now):
    day = book["day"]
    opening, closing = (datetime.fromisoformat(book[k]) for k in ("openAt", "closeAt"))
    # Leave the 60s arrival window plus one minute for publication.
    through = max(
        opening,
        min(
            closing,
            audit_limit(book, now).replace(second=0, microsecond=0) - 2 * MINUTE,
        ),
    )
    funds = {}
    for symbol in SYMBOLS:
        report = reports[symbol]
        if report["protocol"] != PROTOCOLS[symbol]:
            raise ValueError("Unexpected opening ledger")
        dates = [
            e for e in report["events"] if e["date"] == day and e["phase"] == "open"
        ]
        receipt = None
        if dates:
            receipt = datetime.fromisoformat(dates[0]["recordedAt"])
            if not (
                len(dates) == 1
                and datetime.fromisoformat(dates[0]["marketAt"]) == opening
                and opening + 20 * MINUTE <= receipt <= now
            ):
                raise ValueError("Invalid opening time")
        fund = book["funds"][symbol]
        if fund["receipt"] and datetime.fromisoformat(fund["receipt"]) != receipt:
            raise ValueError("Mismatched opening receipts")
        funds[symbol] = summarize_fund(fund, opening, closing, through, receipt)
    return dict(
        openAt=iso(opening),
        closeAt=iso(closing),
        through=iso(through),
        expected=(through - opening) // MINUTE,
        final=through == closing,
        funds=funds,
    )


def et(stamp):
    return (
        datetime.fromisoformat(stamp).astimezone(NY).strftime("%H:%M:%S")
        if stamp
        else "pending"
    )


def lines(day, report):
    yield f"### {day} · 09:30 to {et(report['through'])} ET"
    for symbol, f in report["funds"].items():
        gap = f["gap"]
        longest = (
            f"{gap['minutes']} min ({et(gap['start'])}–{et(gap['end'])} ET)"
            if gap
            else "0 min"
        )
        latency = (
            f"{f['median']:g} / {f['p95']:g} s" if f["p95"] is not None else "unknown"
        )
        yield (
            f"- {symbol} · {f['timely']}/{report['expected']} timely · median / P95 {latency}"
            f" · longest gap {longest} · opening receipt {et(f['receipt'])}"
            f" · scored {f['scored']}/{f['eligible']}"
        )


def alert(day, report, known):
    title = "TradeBo · session quality · " + day + " ET"
    if title in known or not any(f["flags"] for f in report["funds"].values()):
        return
    body = "\n".join(lines(day, report))
    body += (
        "\n\nCheck gaps, P95 delays of 30 seconds or more, an opening receipt after 10:00 ET "
        "or missed eligible scores. Historical downloads are excluded.\n\n"
        f"[Review the session](https://chencharl.github.io/Trade_bo/?session={day}#lab-open)"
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


def run(directory, now, publish=False):
    path = directory / FILE
    before = path.read_bytes() if path.exists() else None
    result = json.loads(before) if before else dict(version=PLAN["version"], days={})
    if result["version"] != PLAN["version"]:
        raise ValueError("Incompatible session audit")
    days = result["days"]
    if not set(days).issubset([PLAN["baseline"], *PLAN["dates"]]):
        raise ValueError("Unexpected session")
    if (
        result.get("complete")
        and not result.get("alertsPending")
        and all(days.get(day, {}).get("final") for day in PLAN["dates"])
    ):
        return result
    cal = calendar(
        max(now, datetime.fromisoformat(PLAN["dates"][-1]).replace(tzinfo=UTC))
    )
    if full_sessions(cal, PLAN["baseline"], len(PLAN["dates"])) != PLAN["dates"]:
        raise ValueError("Exchange calendar differs from the fixed sample")
    reports = {s: json.loads((directory / LEDGERS[s]).read_bytes()) for s in SYMBOLS}
    for day in [PLAN["baseline"], *PLAN["dates"]]:
        old = days.get(day)
        if now < cal.session_open(day) or (old and old["final"]):
            continue
        record = review(load(directory, day, cal), reports, now)
        if old and (
            record["expected"] < old["expected"]
            or any(
                record["funds"][s]["timely"] < old["funds"][s]["timely"]
                for s in SYMBOLS
            )
        ):
            raise ValueError("Regressing session snapshot")
        days[day] = record
    finished = [d for d in PLAN["dates"] if days.get(d, {}).get("final")]
    for day, r in days.items():
        summarize("\n".join(lines(day, r)))
    if publish and finished:
        pending = [
            d
            for d in finished
            if any(f["flags"] for f in days[d]["funds"].values())
            and d not in result.get("alerted", [])
        ]
        if pending:
            try:
                known = {i["title"] for i in bot_issues()}
                for d in pending:
                    alert(d, days[d], known)
                    result.setdefault("alerted", []).append(d)
                result.pop("alertsPending", None)
            except Exception as error:
                # Preserve the review even if GitHub Issues is unavailable.
                result["alertsPending"] = True
                print("Alert delivery pending:", type(error).__name__)
    result["complete"] = len(finished) == len(PLAN["dates"])
    data = encoded(result)
    if data != before:
        if publish:
            publish_snapshot(
                FILE,
                data,
                before,
                "Review full-session coverage " + str(len(finished)) + "/5",
            )
        path.write_bytes(data)
    if publish and result.get("alertsPending"):
        raise RuntimeError("Published review, alert delivery pending")
    return result


def request_close(now, sleep=time.sleep):
    cal = calendar(now)
    day = now.astimezone(NY).date().isoformat()
    if not cal.is_session(day):
        return
    close = cal.session_close(day)
    if close <= now < close + 10 * MINUTE:
        sleep(max(0, (close + 2 * MINUTE - now).total_seconds()))
        gh("workflow", "run", "etf-minute-audit.yml", "--repo", REPO, "--ref", "main")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--publish", action="store_true")
    parser.add_argument("--request-close", action="store_true")
    args = parser.parse_args()
    if args.request_close:
        request_close(datetime.now(UTC))
    else:
        run(args.directory, datetime.now(UTC), args.publish)
