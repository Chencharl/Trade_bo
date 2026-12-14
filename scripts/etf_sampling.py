"""Audit actual five-minute collections and recover exact minute closes in a separate ledger."""

import argparse
import hashlib
import json
import math
from datetime import datetime, timedelta, timezone
from pathlib import Path
from http.client import HTTPException

from exchange_calendars import get_calendar

from etf_intraday import (
    START,
    STEP,
    timely,
    SAMPLING_VERSION as VERSION,
    VERSION as TAPE_VERSION,
)
from etf_stress import encoded
from spy_forward import iso, PROTOCOLS
from spy_forward_ops import NY, REPO, bot_issues, gh
from spy_forward_publish import publish_snapshot
from spy_source import get

UTC = timezone.utc


def scheduled(start, end):
    due = start + timedelta(minutes=2)
    while due < end:
        yield due
        due += STEP


def live_slots(batches, start, end):
    slots = list(scheduled(start, end))
    result = {iso(d): [] for d in slots}
    for b in batches:
        at, quote = (datetime.fromisoformat(b[k]) for k in ("at", "quoteAt"))
        if not start <= quote <= at < end or at < slots[0]:
            continue
        due = slots[(at - slots[0]) // STEP]
        result[iso(due)].append(
            dict(
                at=b["at"],
                quoteAt=b["quoteAt"],
                price=b["price"],
                fresh=timely(start, at, quote),
            )
        )
    return result


def parse_minute_bars(raw, symbol, start, end, *, require_volume=False):
    chart = json.loads(raw)["chart"]["result"][0]
    meta = chart["meta"]
    if [
        meta.get(k)
        for k in (
            "symbol",
            "currency",
            "exchangeTimezoneName",
            "instrumentType",
            "dataGranularity",
        )
    ] != [symbol, "USD", "America/New_York", "ETF", "1m"]:
        raise ValueError("Unexpected minute feed")
    quote = chart["indicators"]["quote"][0]
    prices = quote["close"]
    stamps = chart["timestamp"]
    if stamps != sorted(set(stamps)) or len(stamps) != len(prices):
        raise ValueError("Invalid bar chronology")
    bars = {}
    for i, (timestamp, price) in enumerate(zip(stamps, prices)):
        t = datetime.fromtimestamp(timestamp, UTC)
        if start <= t < end and t.second == 0 and price is not None:
            if require_volume and (quote["volume"][i] or 0) <= 0:
                continue
            if not math.isfinite(price) or price <= 0:
                raise ValueError("Invalid minute price")
            bars[iso(t + timedelta(minutes=1))] = price
    return bars


def read_bars(symbol, start, end, *, archive=None, require_volume=False):
    if archive is not None and archive.is_file():
        raw = archive.read_bytes()
        return (
            parse_minute_bars(raw, symbol, start, end, require_volume=require_volume),
            hashlib.sha256(raw).hexdigest(),
        )
    args = f"period1={int(start.timestamp())}&period2={int(end.timestamp())}&interval=1m&includePrePost=false"
    for host in ("query1", "query2"):
        try:
            raw = get(
                None,
                f"https://{host}.finance.yahoo.com/v8/finance/chart/{symbol}?{args}",
                **({"timeout": 8} if require_volume else {}),
            )
            bars = parse_minute_bars(
                raw, symbol, start, end, require_volume=require_volume
            )
            if archive is not None:
                archive.write_bytes(raw)
            return bars, hashlib.sha256(raw).hexdigest()
        except (OSError, ValueError, TypeError, KeyError, IndexError, HTTPException):
            if host == "query2":
                raise


def outstanding(slots, recovered, end, now):
    return [
        s
        for s, polls in slots.items()
        if min(datetime.fromisoformat(s) + STEP, end) <= now
        and not any(p["fresh"] for p in polls)
        and s not in recovered
    ]


def audit_day(
    directory,
    symbol,
    start,
    end,
    batches,
    now,
    fetch=read_bars,
    clock=lambda: datetime.now(UTC),
):
    day = start.date().isoformat()
    name = f"sampling/{symbol.lower()}/{day}.json"
    path = directory / name
    before = path.read_bytes() if path.exists() else None
    old = json.loads(before) if before else {}
    if old and (old["version"], old["symbol"], old["openAt"], old["closeAt"]) != (
        VERSION,
        symbol,
        iso(start),
        iso(end),
    ):
        raise ValueError("Sampling receipt identity changed")
    slots = live_slots(batches, start, end)
    recovered = dict(old.get("recovered", {}))
    missing = outstanding(slots, recovered, end, now)
    failed = False
    if missing:
        try:
            bars, digest = fetch(symbol, start, end)
            received = iso(clock())
            for due in missing:
                if due in bars:
                    recovered[due] = dict(
                        price=bars[due], receivedAt=received, digest=digest
                    )
        except (OSError, ValueError, KeyError, TypeError, IndexError, HTTPException):
            failed = True
    record = dict(
        version=VERSION,
        symbol=symbol,
        day=day,
        openAt=iso(start),
        closeAt=iso(end),
        polls={s: p for s, p in slots.items() if p},
        recovered=recovered,
    )
    # Never erase an already published poll if a newer index is not yet visible.
    for s, polls in old.get("polls", {}).items():
        current = record["polls"].get(s, [])
        if current[: len(polls)] != polls:
            raise ValueError("Live sampling receipts regressed")
    checked = iso(min(end, now))
    changed = any(old.get(k) != v for k, v in record.items())
    if changed or not before or old.get("checkedThrough", "") < checked:
        record["checkedThrough"] = max(old.get("checkedThrough", ""), checked)
        publish_snapshot(
            name,
            encoded(record),
            before,
            f"Audit {symbol} five-minute collections for {day}",
        )
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(encoded(record))
    else:
        record["checkedThrough"] = old["checkedThrough"]
    gaps = outstanding(slots, {}, end, now)
    return record, gaps, failed


def notify(record, gaps, known):
    if not gaps:
        return
    symbol, day = record["symbol"], record["day"]
    tag = f"<!-- tradebo-sampling:{symbol}:{day} -->"
    clock = lambda t: datetime.fromisoformat(t).astimezone(NY).strftime("%H:%M")
    body = (
        f"{tag}\n{symbol} missed {len(gaps)} five-minute collection windows on {day}. "
        f"First {clock(gaps[0])} ET, latest {clock(gaps[-1])} ET. "
        f"Historical minute prices recovered for {sum(s in record['recovered'] for s in gaps)} of those windows. "
        "Recovered prices are excluded from live warnings.\n\n"
        f"[Review the scheduled and actual times](https://chencharl.github.io/Trade_bo/?session={day}#lab-open)"
    )
    issue = next((i for i in known if tag in (i["body"] or "")), None)
    if issue and issue["body"] == body:
        return
    url = f"repos/{REPO}/issues"
    if issue:
        gh(
            "api",
            "--method",
            "PATCH",
            url + "/" + str(issue["number"]),
            "--input",
            "-",
            payload={"body": body},
        )
    else:
        gh(
            "api",
            "--method",
            "POST",
            url,
            "--input",
            "-",
            payload={
                "title": f"{symbol} intraday collection gaps · {day}",
                "body": body,
                "assignees": ["Chencharl"],
            },
        )


def archived_batches(directory, book, day, start, end):
    symbol = book["symbol"]
    archive = json.loads(
        (directory / f"intraday/{symbol.lower()}/{day}.json").read_bytes()
    )
    if (
        archive["version"],
        archive["symbol"],
        archive["day"],
        archive["modelHash"],
        archive["openAt"],
        archive["closeAt"],
    ) != (TAPE_VERSION, symbol, day, book["modelHash"], iso(start), iso(end)):
        raise ValueError("Wrong archive")
    return archive["batches"]


def run(directory, symbol):
    now = datetime.now(UTC)
    today = now.astimezone(NY).date()
    begin = max(datetime.fromisoformat(START).date(), today - timedelta(days=6))
    if begin > today:
        return
    cal = get_calendar(
        "XNYS", start=begin - timedelta(days=2), end=today + timedelta(days=2)
    )
    bookpath = directory / f"intraday-{symbol.lower()}.json"
    book = json.loads(bookpath.read_bytes())
    if book["version"] not in ("etf-intraday-1", TAPE_VERSION) or (
        book["symbol"],
        book["modelHash"],
    ) != (
        symbol,
        PROTOCOLS[symbol]["modelHash"],
    ):
        raise ValueError("Wrong tape")
    known = None
    errors = []
    for d in cal.sessions_in_range(str(begin), str(today)):
        day = str(d.date())
        start, end = (
            cal.session_open(d).to_pydatetime(),
            cal.session_close(d).to_pydatetime(),
        )
        if now < start:
            continue
        row = book["days"].get(day, {})
        batches = row.get("batches", [])
        if row.get("historyArchived"):
            batches = archived_batches(directory, book, day, start, end)
        elif "batches" not in row and row.get("latest"):
            # Legacy summary-only days still provide the last actual collection
            # and sometimes the poll which first detected a warning.
            q = row["latest"]
            batches = [dict(at=q["observedAt"], quoteAt=q["at"], price=q["price"])]
            f = row.get("first")
            if f and f["observedAt"] < q["observedAt"]:
                batches.insert(
                    0,
                    dict(
                        at=f["observedAt"],
                        quoteAt=f["latestAt"],
                        price=f["latestPrice"],
                    ),
                )
        record, gaps, failed = audit_day(directory, symbol, start, end, batches, now)
        if gaps:
            if known is None:
                known = bot_issues(details=True)
            notify(record, gaps, known)
        if failed:
            errors.append(day)
    if errors:
        raise RuntimeError("Historical source unavailable for " + ", ".join(errors))


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("directory", type=Path)
    p.add_argument("--symbol", choices=PROTOCOLS, required=True)
    a = p.parse_args()
    run(a.directory, a.symbol)
