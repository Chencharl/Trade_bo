"""Compare the first published minute receipt with a later same-feed reading.

Never feed a re-read into the forward collector, orders, or notification queue.
"""

import argparse
import hashlib
import json
import math
import re
from datetime import datetime
from pathlib import Path

import numpy as np

from etf_intraday import model_at_open
from etf_minute_forward import (
    MINUTE,
    SYMBOLS,
    UTC,
    calendar,
    episodes,
    layout,
    load,
    summarize,
)
from etf_sampling import parse_minute_bars
from spy_source import get
from etf_session_health import PLAN
from etf_store import Journal, validate
from etf_stress import encoded
from spy_forward import iso
from spy_forward_ops import LEDGERS
from spy_forward_publish import publish_snapshot

VERSION = "etf-revisions-1"
LAG = 15 * MINUTE
FINAL_LAG = 30 * MINUTE
dt = datetime.fromisoformat


def compare(fund, basis, opening, through, prices, retrieved, digest):
    if not re.fullmatch("[0-9a-f]{64}", digest) or retrieved < through + LAG:
        raise ValueError("Unverified historical reading")
    if fund["receipt"] and (not basis or dt(fund["receipt"]) != basis[2]):
        raise ValueError("Opening receipt disagreement")
    points = sorted([*fund.get("priceOnly", []), *fund["bars"]], key=lambda p: p["at"])
    pairs = [p for p in points if dt(p["at"]) <= through]
    rows = []
    for p in pairs:
        if dt(p["observedAt"]) >= retrieved:
            raise ValueError("Recheck must follow the original acquisition")
        new = prices.get(p["at"])
        if new is not None and (not math.isfinite(new) or new <= 0):
            raise ValueError("Invalid recheck price")
        rows.append(
            [
                int((dt(p["at"]) - opening) // MINUTE),
                p["price"],
                new,
                p.get("score"),
                None,
            ]
        )
    scored = [row for row in rows if row[3] is not None]
    matched = [row for row in scored if row[2] is not None]
    if scored:
        initial = basis[1](np.array([r[1] for r in scored], dtype=float))
        if not np.allclose(initial, [r[3] for r in scored], rtol=0, atol=1e-12):
            raise ValueError("Cannot reproduce initial scores")
    if matched:
        scores = basis[1](np.array([r[2] for r in matched], dtype=float))
        for row, value in zip(matched, scores, strict=True):
            if not 0 <= value <= 1:
                raise ValueError("Invalid revised score")
            row[4] = row[3] if row[1] == row[2] else float(value)

    def triggers(column):
        bars = [dict(at=iso(opening + r[0] * MINUTE), score=r[column]) for r in matched]
        marks = episodes(bars, None, False)
        return [
            [int((dt(m[k]["at"]) - opening) // MINUTE) for m in marks if m[k]]
            for k in ("first", "five")
        ]

    return dict(
        retrieved=iso(retrieved),
        digest=digest,
        rows=rows,
        original=triggers(3),
        revised=triggers(4),
    )


def reread_bars(symbol, start, end, *, require_volume):
    # Slicing the feed with period1 can fabricate zero volume at its first bar.
    # Request whole sessions and then bound the returned bars locally.
    for host in ("query1", "query2"):
        try:
            raw = get(
                None,
                f"https://{host}.finance.yahoo.com/v8/finance/chart/{symbol}?range=5d&interval=1m&includePrePost=false",
                timeout=8,
            )
            series = parse_minute_bars(
                raw, symbol, start, end, require_volume=require_volume
            )
            if not series:
                raise ValueError("Session missing in recheck")
            return series, hashlib.sha256(raw).hexdigest()
        except (OSError, ValueError, KeyError, TypeError, IndexError):
            if host == "query2":
                raise


def report_for(book, reports, now, fetch=reread_bars, clock=lambda: datetime.now(UTC)):
    validate(book)
    start, end = map(dt, (book["openAt"], book["closeAt"]))
    final = now >= end + FINAL_LAG
    # Only mature, published minutes. A missing receipt stays absent.
    through = min(end, now.replace(second=0, microsecond=0) - LAG)
    if not final:
        through = min(
            through,
            dt(book.get("sealedThrough") or book.get("through") or book["openAt"]),
        )
    if through <= start:
        return None
    funds = {}
    for symbol in SYMBOLS:
        basis = model_at_open(reports[symbol], symbol, book["day"])
        data, digest = fetch(symbol, start, through, require_volume=True)
        funds[symbol] = compare(
            book["funds"][symbol], basis, start, through, data, clock(), digest
        )
    return dict(
        version=VERSION,
        day=book["day"],
        modelHash=book["modelHash"],
        openAt=book["openAt"],
        through=iso(through),
        afterClose=final,
        funds=funds,
    )


def complete(result):
    return result["afterClose"] and all(
        all(r[2] is not None for r in f["rows"]) for f in result["funds"].values()
    )


def run(root, now, publish=False, journal=None):
    reports = {s: json.loads((root / name).read_bytes()) for s, name in LEDGERS.items()}
    cal = calendar(now)
    errors = []
    for day in PLAN["dates"]:
        start, end = cal.session_open(day), cal.session_close(day)
        if now < start + 30 * MINUTE or not layout(root, day).exists():
            continue
        name = f"revisions/{day}.json"
        path = root / name
        before = path.read_bytes() if path.exists() else None
        old = json.loads(before) if before else None
        if old:
            if old.get("version") != VERSION or old.get("day") != day:
                raise ValueError("Different comparison contract")
            if complete(old):
                if journal:
                    journal.reread(old)
                continue
            latest = max(dt(f["retrieved"]) for f in old["funds"].values())
            if now < latest + 15 * MINUTE and not (
                now >= end + FINAL_LAG and not old["afterClose"]
            ):
                continue
        try:
            book = load(root, day, cal)
            if journal:
                journal.checkpoint(book, "published")
            result = report_for(book, reports, now)
            if not result:
                continue
            if old and result["through"] < old["through"]:
                raise ValueError("Recheck regressed")
            for symbol, f in result["funds"].items():
                rows = f["rows"]
                paired = [r for r in rows if r[2] is not None]
                scored = [r for r in paired if r[3] is not None]
                changes = sum(r[1] != r[2] for r in paired)
                flips = sum((r[3] < 0.5) != (r[4] < 0.5) for r in scored)
                summarize(
                    f"{day} {symbol} · {len(paired)}/{len(rows)} paired · {changes} revised · {flips}/{len(scored)} threshold changes"
                )
                if old:
                    prior = {r[0]: r for r in old["funds"][symbol]["rows"]}
                    current = {r[0]: r for r in rows}
                    if any(
                        i not in current or r[1::2] != current[i][1::2]
                        for i, r in prior.items()
                    ):
                        raise ValueError("First observation changed")
            if journal:
                journal.reread(result)
            data = encoded(result)
            if publish:
                publish_snapshot(
                    name, data, before, "Compare first and later ETF prints " + day
                )
            path.parent.mkdir(exist_ok=True)
            path.write_bytes(data)
            if result["afterClose"] and not complete(result):
                errors.append(day + " recheck incomplete")
        except Exception as exc:
            errors.append(day + " " + type(exc).__name__)
    if errors:
        raise RuntimeError("Revision review needs retry: " + ", ".join(errors))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("--publish", action="store_true")
    parser.add_argument("--db", type=Path)
    args = parser.parse_args()
    journal = Journal(args.db) if args.db else None
    try:
        run(args.root, datetime.now(UTC), args.publish, journal)
    finally:
        if journal:
            journal.close()
