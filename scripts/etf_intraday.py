"""Collect regular-session ETF quotes and reconcile provisional warnings with verified closes."""

import argparse
import copy
import hashlib
import json
import math
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.error import URLError
from http.client import HTTPException

import numpy as np
from exchange_calendars import get_calendar

from etf_forward_checks import START as MINUTE_WARNING_START
from etf_open_monitor import scan
from etf_signal_alerts import eastern
from etf_stress import encoded, projected_scores
from spy_forward import PROTOCOLS, iso, locked_inputs, observed_rows
from spy_forward_ops import LEDGERS, NY, REPO, bot_issues, gh
from spy_forward_publish import publish_snapshot
from spy_source import get

VERSION = "etf-intraday-2"
SAMPLING_VERSION = "etf-sampling-1"
STEP = timedelta(minutes=5)
START = "2026-12-07"
UTC = timezone.utc


def window(start, at):
    first = start + timedelta(minutes=2)
    return first + max(0, (at - first) // STEP) * STEP


def timely(start, received, quote):
    return received - quote <= STEP and quote >= window(start, received) - timedelta(
        minutes=2
    )


def live_session(cal, now):
    day = now.astimezone(NY).date().isoformat()
    if day < START or not cal.is_session(day):
        return None
    start, end = (
        cal.session_open(day).to_pydatetime(),
        cal.session_close(day).to_pydatetime(),
    )
    return (start, end) if start <= now < end else None


def fetch_chart(symbol, *, host=None, window=None, timeout=6):
    hosts = (host,) if host else ("query1", "query2")
    if not set(hosts).issubset({"query1", "query2"}):
        raise ValueError("Unexpected chart host")
    query = (
        "range=1d"
        if not window
        else f"period1={int(window[0].timestamp())}&period2={int(window[1].timestamp())}"
    )
    for host in hosts:
        try:
            url = f"https://{host}.finance.yahoo.com/v8/finance/chart/{symbol}?{query}&interval=1m&includePrePost=false"
            raw = get(None, url, timeout=timeout)
            return (
                json.loads(raw)["chart"]["result"][0],
                hashlib.sha256(raw).hexdigest(),
            )
        except (URLError, TimeoutError, ValueError, KeyError, IndexError, TypeError):
            if host == hosts[-1]:
                raise


def prices(chart, symbol, session, received):
    start, end = session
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
        raise ValueError("Wrong ETF quote feed")
    stamps = chart["timestamp"]
    close = chart["indicators"]["quote"][0]["close"]
    if len(stamps) != len(close) or stamps != sorted(set(stamps)):
        raise ValueError("Invalid minute chronology")
    through = datetime.fromtimestamp(meta["regularMarketTime"], UTC)
    if not start <= through <= received:
        raise ValueError("Feed clock outside the current regular session")
    result = []

    def add(at, price, kind):
        if price is None or not (start <= at < end and at <= through):
            return
        if (
            not isinstance(price, (int, float))
            or not math.isfinite(price)
            or price <= 0
        ):
            raise ValueError("Invalid quote price")
        result.append((at, float(price), kind))

    for stamp, value in zip(stamps, close, strict=True):
        # Yahoo labels a minute bar by its opening time. Exclude the partial tail.
        at = datetime.fromtimestamp(stamp, UTC)
        if at >= start and at.second == 0:
            add(at + timedelta(minutes=1), value, "minute")
    add(through, meta["regularMarketPrice"], "trade")
    if not result:
        raise ValueError("No eligible regular-session quote")
    # At a minute boundary the previous bar close and a new trade can differ.
    # Preserve both in that order, even if the trade has already recovered.
    return result


def model_at_open(report, symbol, day):
    lock = PROTOCOLS[symbol]
    if report["protocol"] != lock:
        raise ValueError("Wrong ledger")
    events = report["events"]
    index = next(
        (i for i, e in enumerate(events) if (e["date"], e["phase"]) == (day, "open")),
        None,
    )
    if index is None:
        return None
    if index == 0:
        raise ValueError("Missing previous close")
    opening = events[index]
    prior = events[index - 1]
    if prior["phase"] != "close" or prior["nextOpenAt"] != opening["marketAt"]:
        raise ValueError("Unmatched opening")
    seed, model = locked_inputs(lock)
    rows = [(d, v, v, 0, "") for d, v in seed["history"]] + observed_rows(
        events[:index]
    )
    op = round(opening["level"] * lock["baseClose"] / 100, 6)
    gap = opening["level"] / prior["level"] - 1
    div = opening["distribution"] / prior["level"]

    def scores(levels):
        return projected_scores(
            rows, model, np.full_like(levels, gap), levels / op - 1, div
        )

    return op, scores, datetime.fromisoformat(opening["recordedAt"])


def observe(previous, samples, session, now, basis, digest):
    start, end = session
    if not start <= now < end:
        raise ValueError("Cannot record a warning outside the exchange session")
    row = (
        copy.deepcopy(previous)
        if previous
        else dict(
            openAt=iso(start),
            closeAt=iso(end),
            first=None,
            scannedThrough=None,
            closing=None,
        )
    )
    if row["closing"] or row.get("historyArchived"):
        return row
    batches = row.setdefault("batches", [])
    last = batches[-1] if batches else None
    if last and iso(now) <= last["at"]:
        return row
    at, price, kind = samples[-1]
    prior = row.get("latest")
    watermark = datetime.fromisoformat(prior["at"]) if prior else start
    previous_poll = datetime.fromisoformat(last["at"]) if last else start

    def slot(t):
        return (t - start) // timedelta(minutes=5)

    # A skipped collection bucket or a stalled feed starts a new segment. Never
    # use the provider's full-day response to reconstruct the missing interval.
    joined = (
        slot(now) - slot(previous_poll) <= (1 if last else 0)
        and now - previous_poll <= timedelta(minutes=7, seconds=30)
        and at - watermark <= timedelta(minutes=7, seconds=30)
        and window(start, now) - window(start, previous_poll) <= STEP
        and (
            not last
            or timely(start, previous_poll, datetime.fromisoformat(last["quoteAt"]))
        )
        and (last is not None or prior is None)
    )
    history = samples if joined else [samples[-1]]
    seen = {
        (v[0], v[1], v[3])
        for b in reversed(batches)
        for v in b["points"]
        if v[0] == iso(watermark)
    }
    points = []
    for t, p, k in history:
        key = (iso(t), p, k)
        if t >= watermark and key not in seen:
            points.append([key[0], p, None, k])
            seen.add(key)
    batch = dict(
        at=iso(now),
        quoteAt=iso(at),
        price=price,
        digest=digest,
        joined=joined,
        eligibilityVersion=SAMPLING_VERSION,
        openingAt=iso(basis[2]) if basis else None,
        points=points,
    )
    batches.append(batch)
    if prior and at < watermark:
        return row
    fresh = timely(start, now, at)
    latest = dict(
        at=iso(at),
        price=price,
        kind=kind,
        score=None,
        observedAt=iso(now),
        digest=digest,
    )
    threshold = None
    if basis and fresh:
        _, scores, receipt_at = basis
        # A receipt discovered after an earlier poll cannot confer a score on
        # quotes that were already seen. Nor can a later bar repair an outage.
        available = receipt_at
        if last and last["openingAt"] is None:
            available = max(available, previous_poll)
        eligible = [p for p in points if datetime.fromisoformat(p[0]) >= available]
        if eligible:
            values = scores(np.array([p[1] for p in eligible], dtype=float))
            for point, val in zip(eligible, values, strict=True):
                point[2] = float(val)
        repeated_unscored = (
            prior and prior["at"] == iso(at) and prior["score"] is None and not eligible
        )
        if at >= available and not repeated_unscored:
            threshold = scan(price, lambda returns: scores(price * (1 + returns)))
            latest["score"] = threshold["flatScore"]
            row["scannedThrough"] = iso(at)
            if not row["first"]:
                first = next((p for p in eligible if p[2] < 0.5), None)
                if first:
                    row["first"] = dict(
                        at=first[0],
                        price=first[1],
                        score=first[2],
                        kind=first[3],
                        observedAt=iso(now),
                        digest=digest,
                        latestScore=latest["score"],
                        latestPrice=price,
                        latestAt=iso(at),
                    )
    row.update(latest=latest, threshold=threshold)
    return row


def store_past_sessions(directory, book, today):
    # Publish immutable dated history before replacing it with a reference.
    # On retry the same bytes are accepted, including after an interrupted write.
    for day, row in book["days"].items():
        if day >= today or "batches" not in row:
            continue
        name = f"intraday/{book['symbol'].lower()}/{day}.json"
        data = encoded(
            dict(
                version=VERSION,
                symbol=book["symbol"],
                day=day,
                modelHash=book["modelHash"],
                openAt=row["openAt"],
                closeAt=row["closeAt"],
                batches=row["batches"],
            )
        )
        path = directory / name
        if path.exists():
            if path.read_bytes() != data:
                raise ValueError("Archived intraday history differs")
        else:
            publish_snapshot(
                name, data, None, f"Archive {book['symbol']} session {day}"
            )
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
        row["historyArchived"] = True
        del row["batches"]


def reconcile(book, monitor):
    if (
        monitor["symbol"] != book["symbol"]
        or monitor["version"] != "etf-observed-open-1"
        or monitor["modelHash"] != book["modelHash"]
    ):
        raise ValueError("Wrong closing monitor")
    for day, row in book["days"].items():
        if row["closing"] is not None:
            continue
        m = monitor["days"].get(day)
        if not m or not m["closing"]:
            continue
        if (m["openAt"], m["closeAt"]) != (row["openAt"], row["closeAt"]):
            raise ValueError("Session mismatch")
        c = m["closing"]
        row["closing"] = dict(
            actual=c["actual"],
            action=c["action"],
            agrees=c["agrees"],
            recordedAt=c["recordedAt"],
        )


def outcome(closing):
    if closing["action"] == "missed":
        return "The official close was missed. Outcome unavailable."
    action = {
        "sell": "Confirmed. The official close scheduled a paper sale.",
        "hold": "Not confirmed. The official close kept the ETF invested.",
        "cash": "No new reduction. The account was already in cash.",
        "buy": "Not confirmed. The official close scheduled a purchase.",
    }[closing["action"]]
    return (
        f"{action} Recorded score {closing['actual']:.2%} at {eastern(closing['recordedAt'])}."
        + (" Closing model check differs." if closing["agrees"] is False else "")
    )


def sync_issues(book):
    warnings = [
        (d, r)
        for d, r in book["days"].items()
        if d < MINUTE_WARNING_START and r["first"]
    ]
    if not warnings:
        return
    known = bot_issues(details=True)
    for day, row in warnings:
        s = book["symbol"]
        f = row["first"]
        title = f"{s} intraday model warning · {day}"
        identity = f"<!-- tradebo-intraday:{s}:{day} -->"
        score = f"{f['score']:.2%}"
        body = (
            f"{identity}\nFirst observed sub-50% sample at {eastern(f['at'])}: ${f['price']:.4f}, provisional closing score {'<50.00%' if score == '50.00%' else score}. "
            f"Detected {eastern(f['observedAt'])}. Latest quote in that batch: ${f['latestPrice']:.4f} at {eastern(f['latestAt'])}, score {f['latestScore']:.2%}. "
            f"Only the official closing decision can schedule a simulated order.\n\n[Open the {s} session](https://chencharl.github.io/Trade_bo/?session={day}#lab-open)"
        )
        marker = "<!-- tradebo-intraday-close-v1 -->"
        checked = (
            "\n\n" + marker + "\n" + outcome(row["closing"]) if row["closing"] else ""
        )
        issue = next(
            (i for i in known if identity in (i["body"] or "") or i["title"] == title),
            None,
        )
        if issue is None:
            gh(
                "api",
                "--method",
                "POST",
                f"repos/{REPO}/issues",
                "--input",
                "-",
                payload={
                    "title": title,
                    "body": body + checked,
                    "assignees": ["Chencharl"],
                },
            )
        elif checked and marker not in (issue["body"] or ""):
            gh(
                "api",
                "--method",
                "PATCH",
                f"repos/{REPO}/issues/{issue['number']}",
                "--input",
                "-",
                payload={"body": (issue["body"] or "") + checked},
            )


def run(directory, symbol, target=None):
    filename = "intraday-" + symbol.lower() + ".json"
    path = directory / filename
    old = path.read_bytes() if path.exists() else None
    book = (
        json.loads(old)
        if old
        else dict(
            version=VERSION,
            symbol=symbol,
            modelHash=PROTOCOLS[symbol]["modelHash"],
            revision=0,
            days={},
        )
    )
    before = encoded(book)
    if book["version"] == "etf-intraday-1":
        book["version"] = VERSION
    if (book["version"], book["symbol"], book["modelHash"]) != (
        VERSION,
        symbol,
        PROTOCOLS[symbol]["modelHash"],
    ):
        raise ValueError("Wrong intraday archive")
    monitor = json.loads(
        (directory / ("open-" + symbol.lower() + ".json")).read_bytes()
    )
    reconcile(book, monitor)
    now = datetime.now(UTC)
    day = now.astimezone(NY).date().isoformat()
    store_past_sessions(directory, book, day)
    cal = get_calendar(
        "XNYS",
        start=(now - timedelta(days=8)).date().isoformat(),
        end=(now + timedelta(days=8)).date().isoformat(),
    )
    session = live_session(cal, now)
    error = None
    if session:
        # A targeted retry can only collect a fresh live quote inside its own
        # window. After expiry the independent audit recovers historical bars.
        due = target or window(session[0], now)
        deadline = min(due + STEP, session[1])
        if (due if target else session[0]) <= now < deadline:
            for delay in (0, 8, 20):
                if delay:
                    if datetime.now(UTC) + timedelta(seconds=delay) >= deadline:
                        break
                    time.sleep(delay)
                if datetime.now(UTC) >= deadline:
                    break
                try:
                    chart, digest = fetch_chart(symbol)
                    received = datetime.now(UTC)
                    if received >= deadline:
                        break
                    quotes = prices(chart, symbol, session, received)
                    report = json.loads((directory / LEDGERS[symbol]).read_bytes())
                    book["days"][day] = observe(
                        book["days"].get(day),
                        quotes,
                        session,
                        received,
                        model_at_open(report, symbol, day),
                        digest,
                    )
                    if quotes and not timely(session[0], received, quotes[-1][0]):
                        raise ValueError("No fresh quote in this window")
                    error = None
                    break
                except (
                    ValueError,
                    KeyError,
                    TypeError,
                    IndexError,
                    OSError,
                    HTTPException,
                ) as exc:
                    error = exc
    if old is None or before != encoded(book):
        book["revision"] += 1
        publish_snapshot(
            filename, encoded(book), old, f"Update {symbol} intraday observations"
        )
        path.write_bytes(encoded(book))
    # Delivery follows durable publication. A retry also checks previously closed issues.
    sync_issues(book)
    if error:
        raise error


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("directory", type=Path)
    p.add_argument("--symbol", choices=LEDGERS, required=True)
    p.add_argument("--slot", help="Retry an exact scheduled UTC window")
    a = p.parse_args()
    target = datetime.fromisoformat(a.slot) if a.slot else None
    if target is not None and (
        target.tzinfo is None
        or target.second
        or target.microsecond
        or target.minute % 5 != 2
    ):
        p.error("Invalid scheduled window")
    run(a.directory, a.symbol, target)
