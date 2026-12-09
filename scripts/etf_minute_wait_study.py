"""Build the paired minute warning study. Cache source files privately and publish derived results."""

import argparse
import hashlib
import json
import math
import os
import subprocess
from concurrent.futures import ProcessPoolExecutor
from datetime import datetime, timedelta
from pathlib import Path

import numpy as np
import pandas as pd
from exchange_calendars import get_calendar

from etf_intraday import model_at_open
from etf_sampling import read_bars
from etf_stress import encoded, projected_scores
from spy_forward import PROTOCOLS, ROOT, iso, locked_inputs
from spy_forward_ops import LEDGERS
from spy_source import get
from spy_study import observations, predict

ARCHIVE = "eff0dac55d843b3b83caec819efa213021a3e3e5"
RECEIPTS = "5879937ef08397cc6c3fac1a1287f4f5db83166f"
START, END = "2022-01-03", "2026-12-08"
ARCHIVE_END, RECENT = "2026-10-23", "2026-11-09"
VERSION = "etf-minute-waits-2"
WAITS = (0, 5, 10, 15)
PHASES = ("history", "before", "eligible")


def cached(path, url):
    if not path.is_file():
        raw = get(None, url)
        tmp = path.with_suffix(path.suffix + ".part")
        tmp.write_bytes(raw)
        tmp.replace(path)
    return path


def daily_context(folder, s, cal):
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{s}?period1=1609459200&period2=1796774400&interval=1d&events=div%2Csplits"
    path = cached(folder / f"{s}-daily.json", url)
    c = json.loads(path.read_bytes())["chart"]["result"][0]
    meta = c["meta"]
    if [
        meta[k]
        for k in (
            "symbol",
            "exchangeTimezoneName",
            "currency",
            "dataGranularity",
            "instrumentType",
        )
    ] != [s, "America/New_York", "USD", "1d", "ETF"] or c.get("events", {}).get(
        "splits"
    ):
        raise ValueError("Unexpected daily series")
    days = [
        datetime.fromtimestamp(ts, tz=cal.tz).date().isoformat()
        for ts in c["timestamp"]
    ]
    if days != [str(d.date()) for d in cal.sessions_in_range("2021-01-04", END)]:
        raise ValueError("Incomplete or revised daily calendar")
    div = {
        datetime.fromtimestamp(v["date"], tz=cal.tz).date().isoformat(): v["amount"]
        for v in c.get("events", {}).get("dividends", {}).values()
    }
    q = c["indicators"]["quote"][0]
    rows = [
        (d, o, cl, div.get(d, 0), "")
        for d, o, cl in zip(days, q["open"], q["close"], strict=True)
    ]
    if not all(
        math.isfinite(o) and math.isfinite(cl) and min(o, cl) > 0
        for _, o, cl, _, _ in rows
    ):
        raise ValueError("Invalid daily price")
    return rows


def archived_prices(folder, s):
    url = f"https://huggingface.co/datasets/syncster-data/historical-market-data/resolve/{ARCHIVE}/data/stocks/1m/{s[0]}/{s}.parquet"
    p = cached(folder / f"{s}.parquet", url)
    df = pd.read_parquet(p, columns=["ts", "symbol", "close", "volume"])
    df = df.set_index("ts")
    if (
        str(df.index.tz) != "UTC"
        or df.index.has_duplicates
        or not df.index.is_monotonic_increasing
        or not df.symbol.eq(s).all()
    ):
        raise ValueError("Invalid minute archive identity or timestamps")
    df.index = df.index.as_unit("ns")
    df = df.loc[START:ARCHIVE_END]
    if not (df.index == df.index.floor("min")).all():
        raise ValueError("Minute labels must be bar starts")
    price = df.close.where(df.volume.gt(0)).dropna()
    if not np.isfinite(price).all() or not price.gt(0).all():
        raise ValueError("Invalid archive close")
    return price, hashlib.sha256(p.read_bytes()).hexdigest()


def stretches(scores, prices, split, has_receipt):
    """One timer per uninterrupted below-threshold stretch within each receipt period."""
    n = len(scores)
    ranges = (
        [("before", 0, split), ("eligible", split, n)]
        if has_receipt
        else [("history", 0, n)]
    )
    events = []
    for phase, left, right in ranges:
        i = left
        while i < right:
            if scores[i] is None or scores[i] >= 500000:
                i += 1
                continue
            start = i
            while i < right and scores[i] is not None and scores[i] < 500000:
                i += 1
            recovered = i if i < right and scores[i] is not None else None
            bounded = (
                start > 0
                and scores[start - 1] is not None
                and scores[start - 1] >= 500000
            )
            moves = [
                (
                    float(prices[start + w] / prices[start] - 1)
                    if start + w < i and start + w < n - 1
                    else None
                )
                for w in WAITS
            ]
            events.append(
                dict(
                    phase=phase,
                    first=start,
                    last=i - 1,
                    recovery=recovered,
                    bounded=bounded,
                    moves=moves,
                )
            )
    return events


def totals():
    return dict(
        days=0,
        minutes=0,
        possible=0,
        lowDays=0,
        runs=0,
        sales=0,
        unknownClose=0,
        rules=[
            dict(
                hits=0,
                quick=0,
                missed=0,
                unknown=0,
                changeSum=0.0,
                falling=0,
                fallSum=0.0,
            )
            for _ in WAITS
        ],
    )


def accumulate(total, scores, events, sale, left, right, phase):
    outcomes = []
    count = sum(x is not None for x in scores[left:right])
    total["days"] += int(count > 0)
    total["minutes"] += count
    total["possible"] += right - left
    total["lowDays"] += int(len(events) > 0)
    total["runs"] += len(events)
    compare = phase != "before"
    total["sales"] += int(compare and sale is True)
    total["unknownClose"] += int(compare and sale is None and count > 0)
    stop = min(len(scores) - 1, right)
    complete = stop > left and all(x is not None for x in scores[left:stop])
    for j, w in enumerate(WAITS):
        row = total["rules"][j]
        hits = [e["moves"][j] for e in events if e["moves"][j] is not None]
        row["hits"] += len(hits)
        row["changeSum"] += sum(hits)
        falls = [v for v in hits if v < 0]
        row["falling"] += len(falls)
        row["fallSum"] += sum(falls)
        row["quick"] += sum(
            e["bounded"]
            and e["recovery"] is not None
            and e["recovery"] - e["first"] <= w
            and e["moves"][j] is None
            for e in events
        )
        if compare and sale:
            outcome = "warned" if hits else "missed" if complete else "unknown"
            outcomes.append(outcome)
            if not hits:
                row[outcome] += 1
    return outcomes


def forward_action(ledger, day):
    held = False
    for fill in ledger["fills"]:
        if (
            fill["rule"] == "model"
            and fill["date"] <= day
            and fill["side"] in ("buy", "sell")
        ):
            held = fill["side"] == "buy"
    event = next(
        e for e in ledger["events"] if e["date"] == day and e["phase"] == "close"
    )
    if event["signal"] is None:
        return None, None
    target = event["signal"]["targets"]["model"]
    return (
        ("hold" if held else "buy") if target else ("sell" if held else "cash")
    ), event["signal"]["probability"]


def fund(folder, s):
    cal = get_calendar("XNYS", start="2021-01-01", end=END)
    lock = PROTOCOLS[s]
    seed, model = locked_inputs(lock)
    ledger = json.loads(
        subprocess.check_output(["git", "show", f"{RECEIPTS}:{LEDGERS[s]}"])
    )
    if ledger["protocol"] != lock:
        raise ValueError("Different forward model")
    rows = daily_context(folder, s, cal)
    x, _ = observations(rows)
    closing = predict(model, x)
    series, archive_hash = archived_prices(folder, s)
    opening = {e["date"]: e for e in ledger["events"] if e["phase"] == "open"}
    totals_by_phase = {p: totals() for p in PHASES}
    details = {}
    index = {}
    for i, (d, op, _, div, _) in enumerate(rows):
        if d < START:
            continue
        start, end = (
            cal.session_open(d).to_pydatetime(),
            cal.session_close(d).to_pydatetime(),
        )
        grid = pd.date_range(start, end, freq="min", inclusive="left")
        if d <= ARCHIVE_END:
            prices = series.loc[start:end].reindex(grid).to_numpy(float)
            source = "archive"
        elif d >= RECENT:
            retained = (
                datetime.fromisoformat("2026-11-09T19:41:00+00:00")
                if d == RECENT
                else start
            )
            bars, _ = read_bars(s, retained, end, archive=folder / f"{s}-{d}.json")
            prices = np.array(
                [
                    bars.get(iso(k.to_pydatetime() + timedelta(minutes=1)), np.nan)
                    for k in grid
                ]
            )
            source = "yahoo"
        else:
            prices = np.full(len(grid), np.nan)
            source = None
        present = np.isfinite(prices)
        if present.any() and np.max(np.abs(prices[present] / op - 1)) > 0.30:
            raise ValueError(f"Check minute price basis {s} {d}")
        event = opening.get(d)
        if d >= lock["firstSignal"] and not event:
            raise ValueError("Missing opening receipt")
        if event:
            recorded = event["recordedAt"]
            basis = model_at_open(ledger, s, d) if d != lock["firstSignal"] else None
            action, actual = forward_action(ledger, d)
        else:
            recorded = None
            basis = None
            actual = float(closing[i])
            held = closing[i - 1] >= 0.5
            action = (
                ("hold" if held else "buy")
                if actual >= 0.5
                else ("sell" if held else "cash")
            )
        if basis:
            values = basis[1](prices[present]) if present.any() else []
        else:
            history = rows[i - 126 : i]
            previous = rows[i - 1][2]
            g = op / previous - 1
            ratio = div / previous
            if event:
                # The launch opening has no preceding event. Its preceding close is the verified seed anchor.
                history = [(t, v, v, 0, "") for t, v in seed["history"]]
                g = event["level"] / 100 - 1
                op = round(event["level"] * lock["baseClose"] / 100, 6)
                ratio = event["distribution"] / 100
            values = (
                projected_scores(
                    history,
                    model,
                    np.full(present.sum(), g),
                    prices[present] / op - 1,
                    ratio,
                )
                if present.any()
                else []
            )
        if any(not 0 <= v <= 1 for v in values):
            raise ValueError("Invalid model score")
        scores = [None] * len(grid)
        for k, v in zip(np.flatnonzero(present), values, strict=True):
            scores[k] = int(math.floor(float(v) * 1e6))
        split = (
            min(
                len(scores),
                max(
                    0,
                    math.ceil(
                        (datetime.fromisoformat(recorded) - start).total_seconds() / 60
                    )
                    - 1,
                ),
            )
            if recorded
            else 0
        )
        events = stretches(scores, prices, split, event is not None)
        sale = action == "sell" if action is not None else None
        phases = (
            [("history", 0, len(scores))]
            if not event
            else [("before", 0, split), ("eligible", split, len(scores))]
        )
        exits = {}
        for phase, left, right in phases:
            group = totals_by_phase[phase]
            outcomes = accumulate(
                group,
                scores,
                [e for e in events if e["phase"] == phase],
                sale,
                left,
                right,
                phase,
            )
            if outcomes:
                exits[phase] = outcomes
        details[d] = dict(
            exits=exits,
            priceHash=hashlib.sha256(
                np.asarray(prices, dtype="<f8").tobytes()
            ).hexdigest(),
            openAt=iso(start),
            closeAt=iso(end),
            receipt=recorded,
            source=source,
            scores=scores,
            events=events,
            closeScore=actual,
            action=action,
            split=split,
        )
        index[d] = dict(
            exits=exits,
            bars=int(present.sum()),
            expected=len(scores),
            action=action,
            forward=bool(event),
            lows={p: sum(e["phase"] == p for e in events) for p, _, _ in phases},
            observed={p: int(present[l:r].sum()) for p, l, r in phases},
        )
    return dict(
        summary=totals_by_phase,
        details=details,
        days=index,
        hashes=dict(
            parquet=archive_hash,
            daily=hashlib.sha256(encoded(rows)).hexdigest(),
            model=lock["modelHash"],
            seed=lock["seedHash"],
        ),
    )


def build(folder, output):
    folder.mkdir(parents=True, exist_ok=True)
    output.mkdir(parents=True, exist_ok=True)
    # Two independent workers read local archives. Inference batches the minutes of each session in a matrix.
    with ProcessPoolExecutor(max_workers=min(2, os.cpu_count() or 1)) as pool:
        jobs = {s: pool.submit(fund, folder, s) for s in LEDGERS}
        funds = {s: job.result() for s, job in jobs.items()}
    days = sorted(funds["SPY"]["days"])
    if days != sorted(funds["VTI"]["days"]):
        raise ValueError("Unpaired exchange calendar")
    for month in sorted({d[:7] for d in days}):
        (output / f"{month}.json").write_bytes(
            encoded(
                dict(
                    version=VERSION,
                    month=month,
                    days={
                        d: {s: funds[s]["details"][d] for s in funds}
                        for d in days
                        if d.startswith(month)
                    },
                )
            )
        )
    report = dict(
        version=VERSION,
        start=START,
        end=END,
        archiveRevision=ARCHIVE,
        receiptRevision=RECEIPTS,
        archiveEnd=ARCHIVE_END,
        recentStart=RECENT,
        summary={s: v["summary"] for s, v in funds.items()},
        hashes={s: v["hashes"] for s, v in funds.items()},
        days={d: {s: funds[s]["days"][d] for s in funds} for d in days},
    )
    (output / "index.json").write_bytes(encoded(report))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cache", type=Path)
    parser.add_argument(
        "--output", type=Path, default=ROOT / "public/research/minute-waits"
    )
    a = parser.parse_args()
    build(a.cache, a.output)
