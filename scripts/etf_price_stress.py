"""Offline sensitivity of the frozen exit rule. Writes only derived model outcomes."""

import argparse
import hashlib
import json
import math
import subprocess
from datetime import datetime
from pathlib import Path

import numpy as np
import pandas as pd
from etf_minute_wait_study import (
    ARCHIVE,
    END,
    archived_prices,
    daily_context,
)
from etf_minute_wait_study import VERSION as WAIT_VERSION
from etf_stress import encoded, projected_scores
from exchange_calendars import get_calendar
from spy_forward import PROTOCOLS, ROOT, locked_inputs

VERSION = "etf-price-stress-1"
DAY = "2026-12-15"
COMMIT = "4aee248089af8da6a662930282bbee916bfa2d7c"
STUDY = ROOT / "public/research/minute-waits"
FUNDS = ("SPY", "VTI")
FIRST = 21  # 09:51 ET, first common score on the calibration date
NEAR = (0.495, 0.505)
LIMIT = 20
# Signed tenths of one cent. Test every value, including the intervening zero.
TICKS = np.arange(-10 * LIMIT, 10 * LIMIT + 1)


def read(name):
    return json.loads(
        subprocess.check_output(["git", "show", f"{COMMIT}:{name}/{DAY}.json"])
    )


def calibration(book, check, reference, symbol):
    """Verify the comparison against the original receipt, including unscored rows."""
    digest = PROTOCOLS[symbol]["modelHash"]
    if not (book["day"] == DAY and book["modelHash"] == digest and book["finished"]):
        raise ValueError("Missing sealed first readings")
    fund = book["funds"][symbol]
    start = datetime.fromisoformat(book["openAt"])
    first = sorted(
        (
            int((datetime.fromisoformat(p["at"]) - start).total_seconds() / 60),
            p["price"],
            p.get("score"),
        )
        for p in fund["priceOnly"] + fund["bars"]
    )
    minutes = [i for i, _, x in first if x is not None]
    if minutes != list(range(FIRST, 390)):
        raise ValueError("Incomplete calibration window")
    paths, stats = {}, {}
    for key, report, version in [
        ("y", check, "etf-revisions-1"),
        ("t", reference, "etf-tencent-check-1"),
    ]:
        if not (
            report["version"] == version
            and report["day"] == DAY
            and report["modelHash"] == digest
            and report["afterClose"] is True
            and report["through"] == book["closeAt"]
            and report["openAt"] == book["openAt"]
        ):
            raise ValueError("Wrong session, feed or model")
        rows = report["funds"][symbol]["rows"]
        if [(m, p, x) for m, p, _, x, _ in rows] != first:
            raise ValueError("First readings disagree")
        scored = [r for r in rows if r[3] is not None]
        if any(
            q is None or q <= 0 or not math.isfinite(q) or z is None or not 0 <= z <= 1
            for _, _, q, _, z in scored
        ):
            raise ValueError("Unpaired calibration minute")
        gaps = np.asarray([q - p for _, p, q, _, _ in scored])
        absolute = sorted(abs(gaps))
        paths[key] = gaps
        stats[key] = {
            "p95": absolute[math.ceil(0.95 * len(gaps)) - 1] * 100,
            "max": absolute[-1] * 100,
            "count": len(gaps),
        }
    return paths, stats


def scenarios(paths, stats, n):
    # Never substitute an intraday observation for the official closing price.
    offsets = {}
    for key, values in stats.items():
        for size in ("p95", "max"):
            for sign in (-1, 1):
                offsets[key + size + ("-" if sign < 0 else "+")] = sign * values[size]
    shifts = {k: np.full(n + 1, c / 100) for k, c in offsets.items()}
    for key, path in paths.items():
        shifts[key] = np.append(path[:n], np.nan)
    return shifts


def intervals(indices):
    result = []
    for m in indices:
        if result and m == result[-1][1] + 1:
            result[-1][1] = int(m)
        else:
            result.append([int(m), int(m)])
    return result


def score_path(history, model, op, div, levels):
    previous = history[-1][2]
    values = levels.ravel()
    mask = np.isfinite(values)
    if np.isinf(values).any() or not (values[mask] > 0).all():
        raise ValueError("Invalid historical or stressed price")
    scores = np.full(values.size, np.nan)
    scores[mask] = projected_scores(
        history,
        model,
        np.full(mask.sum(), op / previous - 1),
        values[mask] / op - 1,
        div / previous,
    )
    if not np.all((scores[mask] >= 0) & (scores[mask] <= 1)):
        raise ValueError("Invalid frozen prediction")
    return scores.reshape(levels.shape)


def pack_grid(changed):
    # Each row describes one closed interval of offsets flipping the same minute.
    # Disconnected intervals and reversals are retained, even for nonmonotone scores.
    edges = np.diff(changed.T.astype(np.int8), axis=1, prepend=0, append=0)
    minutes, starts = np.where(edges == 1)
    _, ends = np.where(edges == -1)
    return np.column_stack((minutes + FIRST, TICKS[starts], TICKS[ends - 1])).tolist()


def session(levels, original, stressed, keys, held, grid, closing):
    """Encode sparse threshold changes. The bell index is the separate daily close."""
    if not np.array_equal(
        np.isnan(stressed[:, :-1]),
        np.broadcast_to(np.isnan(original[:-1]), stressed[:, :-1].shape),
    ):
        raise ValueError("Scenario changed coverage")
    x = original[:-1]
    k = int(np.nanargmin(abs(x - 0.5)))
    changed = ((stressed < 0.5) != (original < 0.5)) & np.isfinite(stressed)
    diffs = {
        name: (np.flatnonzero(row) + FIRST).tolist()
        for name, row in zip(keys, changed, strict=True)
    }
    return {
        "closest": [k + FIRST, x[k]],
        "close": original[-1],
        "held": held,
        "missing": (np.flatnonzero(~np.isfinite(levels[:-1])) + FIRST).tolist(),
        "lows": intervals(np.flatnonzero(x < 0.5) + FIRST),
        "flips": diffs,
        "grid": pack_grid(grid),
        # Compact scores for the separate daily close. Flooring preserves <50%.
        "closeGrid": np.floor(closing * 1e8).astype(int).tolist(),
        "closeTests": {
            k: float(v)
            for k, v in zip(keys, stressed[:, -1], strict=True)
            if np.isfinite(v)
        },
    }


def offset_grid(context, levels, baseline):
    blocks = []
    closing = []
    for start in range(0, len(TICKS), 48):
        shifts = TICKS[start : start + 48, None] / 1000
        scores = score_path(*context, levels + shifts)
        closing.append(scores[:, -1])
        blocks.append((scores < 0.5) != (baseline < 0.5))
    changed = np.vstack(blocks)
    if changed[TICKS == 0].any():
        raise ValueError("Unstable baseline")
    return changed, np.concatenate(closing)


def historical_inputs(cache, symbol, index, cal):
    rows = daily_context(cache, symbol, cal)
    series, digest = archived_prices(cache, symbol)
    hashes = index["hashes"][symbol]
    if (
        digest != hashes["parquet"]
        or hashlib.sha256(encoded(rows)).hexdigest() != hashes["daily"]
        or hashes["model"] != PROTOCOLS[symbol]["modelHash"]
    ):
        raise ValueError("Archive, daily context or frozen weights changed")
    return (
        rows,
        {r[0]: i for i, r in enumerate(rows)},
        series,
        locked_inputs(PROTOCOLS[symbol])[1],
    )


def get_prices(cache, symbol, day, item, series):
    grid = pd.date_range(item["openAt"], item["closeAt"], freq="min", inclusive="left")
    if item["source"] == "archive":
        points = series
    elif item["source"] == "yahoo":
        raw = json.loads((cache / f"{symbol}-{day}.json").read_bytes())["chart"][
            "result"
        ][0]
        if raw["meta"]["symbol"] != symbol:
            raise ValueError("Instrument mismatch")
        points = pd.Series(
            raw["indicators"]["quote"][0]["close"],
            index=pd.to_datetime(raw["timestamp"], unit="s", utc=True),
        )
    else:
        raise ValueError("Missing historical source")
    prices = points.reindex(grid).to_numpy(float)
    if (
        hashlib.sha256(np.asarray(prices, dtype="<f8").tobytes()).hexdigest()
        != item["priceHash"]
    ):
        raise ValueError("Minute archive changed")
    return prices


def build(cache, reference):
    index = json.loads((STUDY / "index.json").read_bytes())
    if index["version"] != WAIT_VERSION or index["archiveRevision"] != ARCHIVE:
        raise ValueError("Unexpected history")
    cal = get_calendar("XNYS", start="2021-01-01", end=END)
    book, check = read("minute-forward"), read("revisions")
    feeds = {s: calibration(book, check, reference, s) for s in FUNDS}
    inputs = {s: historical_inputs(cache, s, index, cal) for s in FUNDS}
    paired = [
        d
        for d, f in index["days"].items()
        if all(f[s]["bars"] and not f[s]["forward"] for s in FUNDS)
    ]
    results = {}
    month = None
    for d in paired:
        if d[:7] != month:
            month = d[:7]
            records = json.loads((STUDY / (month + ".json")).read_bytes())["days"]
        pair = records[d]
        pending = {}
        near = False
        for s in FUNDS:
            item = pair[s]
            rows, lookup, series, model = inputs[s]
            i = lookup[d]
            _, op, close, div, _ = rows[i]
            prices = get_prices(cache, s, d, item, series)
            # Only preceding daily returns enter this session's model.
            context = (rows[i - 126 : i], model, op, div)
            levels = np.append(prices[FIRST - 1 : -1], close)
            baseline = score_path(*context, levels)
            expected = item["scores"][FIRST - 1 : -1]
            if (
                [None if np.isnan(v) else math.floor(v * 1e6) for v in baseline[:-1]]
                != expected
                or abs(baseline[-1] - item["closeScore"]) > 1e-12
                or item["receipt"] is not None
            ):
                raise ValueError("Baseline does not reproduce the locked history")
            near |= bool(np.any((baseline >= NEAR[0]) & (baseline <= NEAR[1])))
            pending[s] = (context, levels, baseline, item["action"] in ("hold", "sell"))
        if not near:
            continue
        result = {}
        for s, (context, levels, baseline, held) in pending.items():
            shifts = scenarios(*feeds[s], len(levels) - 1)
            stressed = score_path(*context, levels + np.stack(list(shifts.values())))
            result[s] = session(
                levels,
                baseline,
                stressed,
                list(shifts),
                held,
                *offset_grid(context, levels, baseline),
            )
        result["bell"] = len(pair["SPY"]["scores"])
        if result["bell"] != len(pair["VTI"]["scores"]):
            raise ValueError("Calendar disagreement")
        results[d] = result
    return {
        "version": VERSION,
        "day": DAY,
        "commit": COMMIT,
        "modelHash": book["modelHash"],
        "history": WAIT_VERSION,
        "start": paired[0],
        "end": paired[-1],
        "screened": len(paired),
        "first": FIRST,
        "near": NEAR,
        "limit": LIMIT,
        "gaps": {s: feeds[s][1] for s in FUNDS},
        "days": results,
    }


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("cache", type=Path)
    p.add_argument("reference", type=Path)
    p.add_argument(
        "--output", type=Path, default=ROOT / "public/research/price-stress.json"
    )
    args = p.parse_args()
    report = build(args.cache, json.loads(args.reference.read_bytes()))
    args.output.write_bytes(encoded(report))
    print(report["screened"], "screened", len(report["days"]), "near the boundary")
