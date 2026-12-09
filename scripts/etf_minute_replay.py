"""Rebuild the December 7–8 minute-close study from pinned receipts and archived Yahoo charts."""

import argparse
import hashlib
import json
import subprocess
from datetime import timedelta
from pathlib import Path

import numpy as np
from exchange_calendars import get_calendar

from etf_intraday import model_at_open
from etf_sampling import read_bars
from etf_stress import encoded
from spy_forward import PROTOCOLS, iso
from spy_forward_ops import LEDGERS

REVISION = "f9cfecc2014c38b8fb9c304cd0ee54da695185a4"
DAYS = ("2026-12-07", "2026-12-08")
VERSION = "etf-minute-close-replay-1"


def receipt(path):
    return json.loads(subprocess.check_output(["git", "show", f"{REVISION}:{path}"]))


def score_session(symbol, day, start, end, bars, ledger, recovery):
    verified = model_at_open(ledger, symbol, day)
    if not verified:
        raise ValueError("Missing verified opening for this study")
    _, score_prices, opened = verified
    lock = PROTOCOLS[symbol]
    if (
        recovery["version"] != "etf-recovery-replay-1"
        or (
            recovery["symbol"],
            recovery["day"],
            recovery["modelHash"],
            recovery["seedHash"],
        )
        != (symbol, day, lock["modelHash"], lock["seedHash"])
        or (recovery["openAt"], recovery["closeAt"], recovery["openingRecordedAt"])
        != (iso(start), iso(end), iso(opened))
    ):
        raise ValueError("Recovery receipt or session mismatch")
    # Index 0 is the end of the first completed bar, one minute after the bell.
    times = [
        iso(start + timedelta(minutes=i + 1))
        for i in range((end - start) // timedelta(minutes=1))
    ]
    if set(bars).difference(times):
        raise ValueError("Price outside the session grid")
    present = [at for at in times if at in bars]
    prices = np.array([bars[t] for t in present], dtype=float)
    if not np.isfinite(prices).all() or np.any(prices <= 0):
        raise ValueError("Invalid minute close")
    values = score_prices(prices) if present else []
    if any(not 0 <= score <= 1 for score in values):
        raise ValueError("Invalid frozen score")
    # Use the same millionth-scale convention as the paired historical stress study.
    # Flooring preserves the model's strict 0.5 cutoff.
    scored = {
        t: int(np.floor(float(v) * 1_000_000))
        for t, v in zip(present, values, strict=True)
    }
    previous = {at: price for at, price, _, _ in recovery["replay"]}
    overlap = set(previous).intersection(bars)
    return dict(
        symbol=symbol,
        day=day,
        openAt=iso(start),
        closeAt=iso(end),
        openingRecordedAt=iso(opened),
        modelHash=lock["modelHash"],
        seedHash=lock["seedHash"],
        priceHash=hashlib.sha256(encoded([[t, bars[t]] for t in present])).hexdigest(),
        comparison=dict(
            recovered=len(previous),
            shared=len(overlap),
            samePrice=sum(previous[t] == bars[t] for t in overlap),
        ),
        scores=[scored.get(t) for t in times],
    )


def build(archive):
    archive.mkdir(parents=True, exist_ok=True)
    calendar = get_calendar("XNYS", start=DAYS[0], end=DAYS[-1])
    result = {}
    for s in LEDGERS:
        ledger = receipt(LEDGERS[s])
        for day in DAYS:
            start, end = (
                f(day).to_pydatetime()
                for f in (calendar.session_open, calendar.session_close)
            )
            bars, _ = read_bars(s, start, end, archive=archive / f"{s}-{day}.json")
            r = score_session(
                s,
                day,
                start,
                end,
                bars,
                ledger,
                receipt(f"replay/{s.lower()}/{day}.json"),
            )
            result.setdefault(day, {})[s] = r
    return dict(version=VERSION, receiptRevision=REVISION, sessions=result)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "archive",
        type=Path,
        help="Private chart directory. Existing files are read offline.",
    )
    args = parser.parse_args()
    print(json.dumps(build(args.archive), separators=(",", ":"), allow_nan=False))
