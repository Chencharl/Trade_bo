"""Independently audit the live clock. Historical observations never enter the writer."""

import argparse
import json
import math
import re
from datetime import datetime, timedelta
from pathlib import Path

import numpy as np

import etf_closing as closing
from etf_bands import DATES

from etf_minute_forward import (
    MINUTE,
    NY,
    UTC,
    REPO,
    START,
    SYMBOLS,
    calendar,
    load,
    summarize,
    trading_window,
)
from etf_intraday import model_at_open
from etf_sampling import read_bars
from etf_stress import encoded
from etf_store import audit_limit
from spy_forward import iso
from spy_forward_ops import LEDGERS, bot_issues, gh, request_worker
from spy_forward_publish import publish_snapshot

VERSION = "etf-minute-coverage-1"


def ensure_worker(workflow, now, **options):
    request_worker(workflow, now, api=gh, **options)


def schedule(cal, now, reports):
    if not trading_window(cal, now):
        return
    day = now.astimezone(NY).date().isoformat()
    start, end = cal.session_open(day), cal.session_close(day)
    if now < end - MINUTE:
        ensure_worker(
            "etf-minute-forward.yml", now, handoff=now < end - 15 * MINUTE, cooldown=2
        )
    if now >= start + 20 * MINUTE and any(
        not any(e["date"] == day and e["phase"] == "open" for e in r["events"])
        for r in reports.values()
    ):
        ensure_worker("spy-forward.yml", now, cooldown=4)


def due_times(start, end, now, receipt):
    # Audit the completed arrival windows. Allow one more minute for remote publication.
    last = (
        end - MINUTE
        if now >= end + MINUTE
        else now.replace(second=0, microsecond=0) - 2 * MINUTE
    )
    first = start + MINUTE
    return [
        iso(first + i * MINUTE)
        for i in range(max(0, 1 + (last - first) // MINUTE))
        if receipt and first + i * MINUTE >= receipt and first + i * MINUTE < end
    ]


def audit_fund(book, symbol, report, now, previous, fetch, clock):
    day = book["day"]
    start, end = (datetime.fromisoformat(book[k]) for k in ("openAt", "closeAt"))
    fund = book["funds"][symbol]
    basis = model_at_open(report, symbol, day)
    receipt = basis[2] if basis else None
    official = iso(receipt) if receipt else None
    if any(r and r != official for r in [fund["receipt"], previous.get("receipt")]):
        raise ValueError("Opening receipt disagreement")
    due = due_times(start, end, audit_limit(book, now), receipt)
    live = {p["at"] for p in fund["bars"]}
    missing = [t for t in due if t not in live]
    recovered = {
        t: p for t, p in previous.get("recovered", {}).items() if t not in live
    }
    pending = [t for t in missing if t not in recovered]
    # The bell is price-only. Its late receipt has a separate location and
    # cannot inflate either live coverage or the number of recovered scores.
    bell = previous.get("bellReplay")
    need_bell = (
        day >= DATES[0]
        and book["finished"]
        and now >= end + MINUTE
        and not any(p["at"] == iso(end) for p in fund.get("priceOnly", []))
    )
    error = None
    if pending or (need_bell and not bell):
        try:
            bars, digest = fetch(symbol, start, min(end, now), require_volume=True)
            received = iso(clock())
            if need_bell and not bell and iso(end) in bars:
                bell = dict(
                    version=closing.VERSION,
                    at=iso(end),
                    price=bars[iso(end)],
                    receivedAt=received,
                    digest=digest,
                )
            times = [t for t in pending if t in bars]
            if times:
                scores = basis[1](np.array([bars[t] for t in times], dtype=float))
                if not np.all((scores >= 0) & (scores <= 1)):
                    raise ValueError("Invalid replay score")
                for t, score in zip(times, scores, strict=True):
                    recovered[t] = dict(
                        price=bars[t],
                        score=float(score),
                        receivedAt=received,
                        digest=digest,
                    )
        except Exception as exc:
            error = type(exc).__name__
    # Only a timely writer receipt may count. Older checkouts can lack a just-published live bar.
    count = sum(t in recovered for t in missing)
    overdue = not receipt and now >= start + 30 * MINUTE
    stalled = len(due) >= 3 and not live.intersection(due[-3:])
    summary = dict(
        receipt=official,
        expected=len(due),
        timely=len(due) - len(missing),
        missing=len(missing),
        recovered=recovered,
        unfilled=len(missing) - count,
        overdue=overdue,
        stalled=stalled,
    )
    if bell is not None:
        if not (
            need_bell
            and set(bell) == {"at", "version", "receivedAt", "price", "digest"}
            and bell["version"] == closing.VERSION
            and bell["at"] == iso(end)
            and datetime.fromisoformat(bell["receivedAt"]) >= end + MINUTE
            and math.isfinite(bell["price"])
            and bell["price"] > 0
            and re.fullmatch("[a-f0-9]{64}", bell["digest"])
        ):
            raise ValueError("Invalid bell replay")
        summary["bellReplay"] = bell
    if summary["timely"] < previous.get("timely", 0) or len(due) < previous.get(
        "expected", 0
    ):
        raise ValueError("Minute receipts regressed")
    return summary, error


def notify(record):
    day = record["day"]
    title = "TradeBo · minute collection gaps · " + day + " ET"
    lines = []
    for symbol, f in record["funds"].items():
        if f["overdue"]:
            lines.append(
                f"- {symbol} · opening receipt overdue. Warning timer blocked."
            )
        elif f["missing"]:
            lines.append(
                f"- {symbol} · {f['missing']} missed live minutes, {f['missing'] - f['unfilled']} recovered for replay, {f['unfilled']} still blank."
            )
    known = next((i for i in bot_issues(details=True) if i["title"] == title), None)
    if not lines and not known:
        return
    body = "\n".join(
        lines or ["Opening receipts received. No missed eligible minutes so far."]
    )
    body += f"\n\n[See coverage and delays](https://chencharl.github.io/Trade_bo/?session={day}#lab-open). Replays never trigger forward warnings. Missing live minutes reset the five-minute timer."
    path = f"repos/{REPO}/issues"
    if not known:
        gh(
            "api",
            "--method",
            "POST",
            path,
            "--input",
            "-",
            payload=dict(title=title, body=body, assignees=["Chencharl"]),
        )
    elif known["body"] != body:
        gh(
            "api",
            "--method",
            "PATCH",
            f"{path}/{known['number']}",
            "--input",
            "-",
            payload=dict(body=body),
        )


def audit_day(
    root,
    book,
    reports,
    now,
    publish=False,
    fetch=read_bars,
    clock=lambda: datetime.now(UTC),
):
    day = book["day"]
    name = f"minute-coverage/{day}.json"
    path = root / name
    before = path.read_bytes() if path.is_file() else None
    old = json.loads(before) if before else {}
    record = dict(
        version=VERSION,
        **{k: book[k] for k in ("day", "modelHash", "openAt", "closeAt")},
    )
    if old and any(old.get(k) != v for k, v in record.items()):
        raise ValueError("Incompatible coverage snapshot")
    record["funds"] = {}
    errors = []
    for s in SYMBOLS:
        item, error = audit_fund(
            book, s, reports[s], now, old.get("funds", {}).get(s, {}), fetch, clock
        )
        record["funds"][s] = item
        summarize(
            f"{day} {s} · timely {item['timely']}/{item['expected']} · replay {item['missing'] - item['unfilled']} · blank {item['unfilled']}"
            + (" · opening overdue" if item["overdue"] else "")
        )
        if error:
            errors.append(f"{day} {s} replay feed failed ({error})")
        if day == now.astimezone(NY).date().isoformat() and (
            item["overdue"] or item["stalled"]
        ):
            errors.append(f"{day} {s} live receipts overdue")
    data = encoded(record)
    if data != before:
        if publish:
            publish_snapshot(
                name, data, before, "Audit live ETF minute coverage " + day
            )
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    if publish and (
        data != before
        or any(f["overdue"] or f["missing"] for f in record["funds"].values())
    ):
        notify(record)
    return errors


def run(directory, now, publish=False):
    cal = calendar(now)
    today = now.astimezone(NY).date()
    reports = {s: json.loads((directory / LEDGERS[s]).read_bytes()) for s in SYMBOLS}
    errors = []
    if publish:
        try:
            schedule(cal, now, reports)
        except Exception as exc:
            errors.append("Worker dispatch failed (" + type(exc).__name__ + ")")
    first = max(datetime.fromisoformat(START).date(), today - timedelta(days=6))
    if today >= first:
        for stamp in reversed(
            cal.sessions_in_range(first.isoformat(), today.isoformat())
        ):
            day = str(stamp.date())
            if now < cal.session_open(day):
                continue
            try:
                errors.extend(
                    audit_day(
                        directory, load(directory, day, cal), reports, now, publish
                    )
                )
            except Exception as exc:
                errors.append(day + " minute audit failed (" + type(exc).__name__ + ")")
    for line in errors:
        print("::error::" + line)
    if errors:
        raise SystemExit(1)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--publish", action="store_true")
    args = parser.parse_args()
    run(args.directory, datetime.now(UTC), args.publish)
