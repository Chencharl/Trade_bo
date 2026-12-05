"""Replay paired historical ETF returns from a common recorded close."""

import argparse
import hashlib
import json
import math
from datetime import date, datetime, timedelta
from pathlib import Path


from spy_forward import PROTOCOLS, ROOT, iso, locked_inputs, observed_rows, summarize
from spy_forward_ops import LEDGERS, NY
from spy_forward_publish import publish_snapshot
from spy_forward_source import quotes
from spy_study import observations, predict

PATHS = ROOT / "research/etf-stress-paths.json"
WINDOWS = {
    "gap": ("2020-03-06", "2020-03-16"),
    "intraday": ("2018-02-02", "2018-02-12"),
    "streak": ("2008-10-03", "2008-10-13"),
}
VERSION = "etf-stress-1"
MIN_BP, MAX_BP, STEP_BP = -1000, 500, 25


def encoded(value):
    return (json.dumps(value, separators=(",", ":"), allow_nan=False) + "\n").encode()


def extract_paths():
    from exchange_calendars import get_calendar

    data = {}
    for key, (first, last) in WINDOWS.items():
        calendar = get_calendar("XNYS", start=first, end=last)
        dates = [str(d.date()) for d in calendar.sessions]
        entry = {"dates": dates[1:], "funds": {}}
        for symbol in LEDGERS:
            src, _ = quotes(first, last, symbol)
            meta = src["meta"]
            days = [
                datetime.fromtimestamp(x, NY).date().isoformat()
                for x in src["timestamp"]
            ]
            if (
                (meta["symbol"], meta["currency"], meta["exchangeTimezoneName"])
                != (symbol, "USD", "America/New_York")
                or days != dates
                or len(days) != 7
                or any(src.get("events", {}).values())
            ):
                raise ValueError(
                    "Historical path requires seven consecutive split- and distribution-free sessions"
                )
            bars = src["indicators"]["quote"][0]
            pairs = list(zip(days, bars["open"], bars["close"], strict=True))
            if not all(math.isfinite(v) and v > 0 for _, o, c in pairs for v in (o, c)):
                raise ValueError("Invalid historical ETF price")
            entry["funds"][symbol] = dict(
                barsHash=hashlib.sha256(encoded(pairs)).hexdigest(),
                gap=[o / pairs[i][2] - 1 for i, (_, o, _) in enumerate(pairs[1:])],
                intraday=[c / o - 1 for _, o, c in pairs[1:-1]],
            )
        data[key] = entry
    return data


def projected_scores(rows, model, g, r, distribution_ratio=0.0):
    import numpy as np

    # The eight frozen features for the next close. All grid cells share the
    # same 20 prior daily returns and lookback levels, never a later bar.
    _, idx = observations(rows)
    total = (1 + g) * (1 + r) - 1 + distribution_ratio
    prior = idx[-20:] / idx[-21:-1] - 1
    recent = np.column_stack([np.broadcast_to(prior, (len(total), 20)), total])
    features = np.column_stack(
        [
            *[idx[-1] * (1 + total) / idx[-n] - 1 for n in (1, 5, 21, 63, 126)],
            recent.std(axis=1, ddof=1),
            g + distribution_ratio,
            r,
        ]
    )
    return predict(model, features)


def next_close(rows, model):
    import numpy as np

    change = np.arange(MIN_BP, MAX_BP + 1, STEP_BP) / 10000
    gap, inside = np.meshgrid(change, change, indexing="ij")
    grid = projected_scores(rows, model, gap.ravel(), inside.ravel())
    declines = -np.arange(1001) / 10000
    flat = np.zeros_like(declines)
    thresholds = {}
    for leg, g, r in (("gap", declines, flat), ("intraday", flat, declines)):
        scores = projected_scores(rows, model, g, r)
        below = np.flatnonzero(scores < 0.5)
        thresholds[leg] = int(below[0]) if below.size else None
    # Flooring retains the exact >= 50% decision on the integer grid.
    return dict(
        grid=np.floor(grid * 1_000_000).astype(int).reshape(gap.shape).tolist(),
        thresholds=thresholds,
    )


def replay_path(rows, model, levels, dates, capital_basis, lock, held):
    path = list(rows)
    start = last = rows[-1][2]
    opens = []
    for i, day in enumerate(dates):
        op = last * (1 + levels["gap"][i])
        opens.append(op)
        if i < len(dates) - 1:
            last = op * (1 + levels["intraday"][i])
            path.append((day, op, last, 0, ""))
    n = len(dates) - 1
    scores = predict(model, observations(path)[0][-n:])
    steps = [
        dict(
            day=dates[i],
            gap=levels["gap"][i],
            intraday=levels["intraday"][i],
            closeMove=path[-n + i][2] / start - 1,
            score=float(p),
        )
        for i, p in enumerate(scores)
    ]
    breach = next(
        (i for i, score in enumerate(scores) if score < lock["threshold"]), None
    )
    sale = None
    if held and breach is not None:
        opening = opens[breach + 1] / start
        at_signal = steps[breach]["closeMove"]
        fill = opening * (1 - lock["slipBp"] / 10000)
        commission = fill * lock["feeBp"] / 10000
        sale = dict(
            index=breach,
            day=dates[breach + 1],
            openPrice=opening * capital_basis,
            fillPrice=fill * capital_basis,
            signalMove=at_signal,
            waitMove=(opening - 1) - at_signal,
            slip=opening * lock["slipBp"] / 10000,
            fee=commission,
            net=fill - commission - 1,
        )
    return dict(steps=steps, sale=sale)


def common_closes(reports):
    closes = {
        s: next((e for e in reversed(r["events"]) if e["phase"] == "close"), None)
        for s, r in reports.items()
    }
    if not all(closes.values()) or len({e["date"] for e in closes.values()}) != 1:
        return None
    return closes


def build(reports, paths):
    from exchange_calendars import get_calendar

    closes = common_closes(reports)
    if not closes:
        return None
    anchor = closes["SPY"]["date"]
    cal = get_calendar(
        "XNYS",
        start=anchor,
        end=(date.fromisoformat(anchor) + timedelta(days=30)).isoformat(),
    )
    days = [str(s.date()) for s in cal.sessions[1:7]]
    result = dict(
        version=VERSION,
        asOf=anchor,
        days=days,
        modelHash=PROTOCOLS["SPY"]["modelHash"],
        pathHash=hashlib.sha256(encoded(paths)).hexdigest(),
        feeBp=PROTOCOLS["SPY"]["feeBp"],
        slipBp=PROTOCOLS["SPY"]["slipBp"],
        opens=[iso(cal.session_open(d)) for d in days],
        closes=[iso(cal.session_close(d)) for d in days[:-1]],
        grid=dict(min=MIN_BP, max=MAX_BP, step=STEP_BP),
        history={k: v["dates"] for k, v in paths.items()},
        funds={},
    )
    for symbol, report in reports.items():
        lock = PROTOCOLS[symbol]
        if report["protocol"] != lock:
            raise ValueError("Unexpected forward protocol")
        e = closes[symbol]
        if e["nextOpenAt"] != result["opens"][0]:
            raise ValueError("Anchor is for a different opening")
        if e["signal"] is None:
            result["funds"][symbol] = None
            continue
        seed, model = locked_inputs(lock)
        events = report["events"][: report["events"].index(e) + 1]
        rows = [(d, v, v, 0, "") for d, v in seed["history"]] + observed_rows(events)
        score = float(predict(model, observations(rows)[0][-1:])[0])
        target = e["signal"]["targets"]["model"]
        if (
            not math.isclose(score, e["signal"]["probability"], abs_tol=1e-12)
            or int(score >= lock["threshold"]) != target
        ):
            raise ValueError("Frozen model does not reproduce the recorded close")
        held = bool(target and summarize(events, lock)["accounts"]["model"]["target"])
        price = e["level"] * lock["baseClose"] / 100
        result["funds"][symbol] = dict(
            price=price,
            score=e["signal"]["probability"],
            held=held,
            recordedAt=e["recordedAt"],
            cases={
                k: replay_path(rows, model, p["funds"][symbol], days, price, lock, held)
                for k, p in paths.items()
            },
            **next_close(rows, model),
        )
    return result


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("ledgers", nargs="?", type=Path)
    p.add_argument("--extract-paths", action="store_true")
    p.add_argument("--check-due", action="store_true")
    p.add_argument("--publish", action="store_true")
    p.add_argument("--output", type=Path)
    a = p.parse_args()
    if a.extract_paths:
        if not a.output or a.publish:
            p.error("Choose an output for the historical return paths")
        a.output.write_bytes(encoded(extract_paths()))
        return
    if not a.ledgers:
        p.error("Supply the published ledgers")
    reports = {s: json.loads((a.ledgers / f).read_bytes()) for s, f in LEDGERS.items()}
    if a.check_due:
        path = a.ledgers / "stress.json"
        old = json.loads(path.read_bytes()) if path.exists() else {}
        closes = common_closes(reports)
        if closes and (old.get("version"), old.get("asOf")) != (
            VERSION,
            closes["SPY"]["date"],
        ):
            print("due=true")
        return
    if bool(a.output) == a.publish:
        p.error("Supply ledgers and choose publication or an output file")
    result = build(
        reports,
        json.loads(PATHS.read_bytes()),
    )
    if result is None:
        if a.publish:
            print("Waiting for a common recorded close")
            return
        raise ValueError("No common closing anchor")
    data = encoded(result)
    if a.publish:
        path = a.ledgers / "stress.json"
        old = path.read_bytes() if path.exists() else None
        if old is not None and json.loads(old)["asOf"] > result["asOf"]:
            raise ValueError("Newer stress report already exists")
        if old != data:
            publish_snapshot(
                path.name, data, old, "Rebase paired stress paths on " + result["asOf"]
            )
    else:
        a.output.write_bytes(data)


if __name__ == "__main__":
    main()
