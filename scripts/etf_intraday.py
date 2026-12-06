"""Collect regular-session ETF quotes and reconcile provisional warnings with verified closes."""

import argparse
import copy
import hashlib
import json
import math
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.error import URLError

import numpy as np
from exchange_calendars import get_calendar

from etf_open_monitor import scan
from etf_signal_alerts import eastern
from etf_stress import encoded, projected_scores
from spy_forward import PROTOCOLS, iso, locked_inputs, observed_rows
from spy_forward_ops import LEDGERS, NY, REPO, bot_issues, gh
from spy_forward_publish import publish_snapshot
from spy_source import get

VERSION = "etf-intraday-1"
MAX_DELAY = timedelta(minutes=20)
START = "2026-12-07"
UTC = timezone.utc


def live_session(cal, now):
    day = now.astimezone(NY).date().isoformat()
    if day < START or not cal.is_session(day):
        return None
    start, end = (
        cal.session_open(day).to_pydatetime(),
        cal.session_close(day).to_pydatetime(),
    )
    return (start, end) if start <= now < end else None


def fetch_chart(symbol):
    for host in ("query1", "query2"):
        try:
            url = f"https://{host}.finance.yahoo.com/v8/finance/chart/{symbol}?range=1d&interval=1m&includePrePost=false"
            raw = get(None, url)
            return json.loads(raw)["chart"]["result"][0], hashlib.sha256(
                raw
            ).hexdigest()
        except (URLError, TimeoutError, ValueError, KeyError, IndexError, TypeError):
            if host == "query2":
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

    return op, scores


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
    if row["closing"] is not None:
        return row
    at, price, kind = samples[-1]
    if previous and iso(at) < previous["latest"]["at"]:
        return row

    def sample(t, p, k, score):
        return dict(
            at=iso(t), price=p, kind=k, score=score, observedAt=iso(now), digest=digest
        )

    latest = sample(at, price, kind, None)
    threshold = None
    if basis:
        op, scores = basis
        threshold = scan(price, lambda returns: scores(price * (1 + returns)))
        latest["score"] = threshold["flatScore"]
        if now - at <= MAX_DELAY:
            candidates = [(start, op, "open"), *samples]
            new = [
                v
                for v in candidates
                if not row["scannedThrough"] or iso(v[0]) >= row["scannedThrough"]
            ]
            if new and not row["first"]:
                values = scores(np.asarray([v[1] for v in new], dtype=float))
                hit = next((i for i, v in enumerate(values) if v < 0.5), None)
                if hit is not None:
                    row["first"] = dict(
                        sample(*new[hit], float(values[hit])),
                        latestScore=latest["score"],
                        latestPrice=price,
                        latestAt=iso(at),
                    )
            row["scannedThrough"] = iso(at)
    if previous and (
        previous["latest"]["at"],
        previous["latest"]["price"],
        previous["latest"]["score"],
    ) == (latest["at"], price, latest["score"]):
        latest = previous["latest"]
    row.update(latest=latest, threshold=threshold)
    return row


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
    warnings = [(d, r) for d, r in book["days"].items() if r["first"]]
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


def run(directory, symbol):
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
    if (book["version"], book["symbol"], book["modelHash"]) != (
        VERSION,
        symbol,
        PROTOCOLS[symbol]["modelHash"],
    ):
        raise ValueError("Wrong intraday archive")
    before = encoded(book)
    monitor = json.loads(
        (directory / ("open-" + symbol.lower() + ".json")).read_bytes()
    )
    reconcile(book, monitor)
    now = datetime.now(UTC)
    day = now.astimezone(NY).date().isoformat()
    cal = get_calendar(
        "XNYS",
        start=(now - timedelta(days=8)).date().isoformat(),
        end=(now + timedelta(days=8)).date().isoformat(),
    )
    session = live_session(cal, now)
    error = None
    if session:
        try:
            chart, digest = fetch_chart(symbol)
            received = datetime.now(UTC)
            if received < session[1]:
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
        except (ValueError, KeyError, TypeError, IndexError, OSError) as exc:
            error = exc
    if old is None or before != encoded(book):
        book["revision"] += 1
        publish_snapshot(
            filename, encoded(book), old, f"Update {symbol} intraday observations"
        )
    # Delivery follows durable publication. A retry also checks previously closed issues.
    sync_issues(book)
    if error:
        raise error


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("directory", type=Path)
    p.add_argument("--symbol", choices=LEDGERS, required=True)
    a = p.parse_args()
    run(a.directory, a.symbol)
