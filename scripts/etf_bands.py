"""Empirical price sensitivity. This module never creates a model signal or order."""

import json
import math
from datetime import datetime, timedelta

import numpy as np
from etf_forward_checks import LOCK
from etf_signal_alerts import eastern
from spy_forward import ROOT

VERSION = "etf-score-band-1"
FILE = "signal-bands.json"
PLAN = json.loads((ROOT / "research/etf-session-health.json").read_bytes())
DATES = PLAN["dates"]
MINUTE = timedelta(minutes=1)
stamp = datetime.fromisoformat
THRESHOLD = LOCK["threshold"]


def profile(report, opening):
    """Daily p95 envelope, frozen before today's open. No same-session calibration."""
    if report["version"] != VERSION or report["modelHash"] != LOCK["modelHash"]:
        raise ValueError("Different score band protocol")
    funds = {}
    for symbol in LOCK["symbols"]:
        samples = {}
        for day in DATES:
            item = report["days"].get(day)
            if not item or day >= opening[:10] or stamp(item["asOf"]) >= stamp(opening):
                continue
            sample = item["funds"][symbol].get("sample")
            if sample:
                samples[day] = sample
        if samples:
            funds[symbol] = summarize(samples)
    return {"version": VERSION, "funds": funds} if funds else None


def summarize(samples):
    radii = []
    n = third = 0
    for sample in samples.values():
        for key, count in (
            ("p95", sample["count"]),
            ("independent", sample["matched"]),
        ):
            if not (isinstance(count, int) and 0 <= count <= 390):
                raise ValueError("Invalid price sample count")
            if count:
                radius = sample[key]
                if not math.isfinite(radius) or not 0 <= radius <= 2:
                    raise ValueError("Check suspect price gap")
                radii.append(radius)
        if not 0 <= sample["matched"] <= sample["count"] or not sample["count"]:
            raise ValueError("Invalid overlap")
        n += sample["count"]
        third += sample["matched"]
    return {"dates": list(samples), "count": n, "matched": third, "radius": max(radii)}


def bounds(score, prices, observed, radius):
    """Re-score both endpoints, all intervening 0.1-cent offsets and the actual print."""
    if not math.isfinite(radius) or not 0 <= radius <= 2:
        raise ValueError("Invalid price radius")
    prices = np.asarray(prices, dtype=float)
    observed = np.asarray(observed, dtype=float)
    if not len(prices) or prices.shape != observed.shape or not np.all(prices > radius):
        raise ValueError("Invalid scores or prices")
    sides = np.r_[np.arange(1, math.ceil(radius * 1000)) / 1000, radius]
    offsets = np.unique(np.r_[-sides, 0, sides])
    # Bound the temporary arrays created by the frozen network on a full-day replay.
    batch = max(1, 32000 // len(offsets))
    if len(prices) > batch:
        return [
            pair
            for i in range(0, len(prices), batch)
            for pair in bounds(
                score, prices[i : i + batch], observed[i : i + batch], radius
            )
        ]
    grid = prices[:, None] + offsets
    values = score(grid.ravel()).reshape(grid.shape)
    if not (
        np.all((0 <= values) & (values <= 1))
        and np.all((0 <= observed) & (observed <= 1))
        and np.allclose(values[:, len(offsets) // 2], observed, atol=1e-10, rtol=0)
    ):
        raise ValueError("Cannot verify live model")
    values[:, len(offsets) // 2] = observed
    return np.column_stack((values.min(axis=1), values.max(axis=1))).tolist()


def capture(book, symbol, basis):
    sample = book.get("calibration", {}).get("funds", {}).get(symbol)
    f = book["funds"][symbol]
    if not sample or not f["bars"] or basis is None:
        return
    p = f["bars"][-1]
    if p["at"] in f.get("ranges", {}):
        return
    if stamp(f["receipt"]) != basis[2]:
        raise ValueError("Different opening receipt")
    pair = bounds(basis[1], [p["price"]], [p["score"]], sample["radius"])[0]
    f.setdefault("ranges", {})[p["at"]] = pair


def starts(f):
    last = None
    for p in f["bars"]:
        at = p["at"]
        pair = f.get("ranges", {}).get(at)
        if not pair or not pair[0] < THRESHOLD <= pair[1]:
            last = None
            continue
        if last is None or stamp(at) - last != MINUTE:
            yield p, pair
        last = stamp(at)


def pending(book):
    if book.get("calibration", {}).get("version") != VERSION:
        return
    for symbol, f in book["funds"].items():
        for p, (lo, hi) in starts(f):
            key = f"{symbol}|band|{p['at']}"
            if key in book["notices"]:
                continue
            title = f"TradeBo {symbol} · 50% boundary · {eastern(p['at'])}"
            body = (
                f"{symbol} at {eastern(p['at'])} scored {p['score']:.5%}. "
                f"Observed price gaps put the score between {lo:.5%} and {hi:.5%}. "
                "This sensitivity alert leaves the five-minute timer and official decision unchanged. "
                f"[Review both funds](https://chencharl.github.io/Trade_bo/?session={book['day']}#lab-open)"
            )
            yield key, title, body
