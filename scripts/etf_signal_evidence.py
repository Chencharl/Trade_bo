"""Explain the last recorded decision using only information available at that close."""

import argparse
import calendar
import json
from datetime import date, timedelta
from pathlib import Path

from spy_forward import PROTOCOLS, iso, locked_inputs, observed_rows
from spy_forward_publish import publish_snapshot
from spy_study import month_rules, observations


def review_times(cal, day):
    session = cal.next_session(day)
    last_day = calendar.monthrange(session.year, session.month)[1]
    month_end = cal.date_to_session(
        date(session.year, session.month, last_day), direction="previous"
    )
    return {
        "nextOpenAt": iso(cal.session_open(session)),
        "dailyReview": iso(cal.session_close(session)),
        "monthlyReview": iso(cal.session_close(month_end)),
    }


def trend_evidence(ends, current, raw, previous, held):
    levels = [v for _, v in ends]
    floor = levels[-3] / current - 1
    ceiling = (sum(levels[-9:]) / 9) / current - 1
    if raw:
        branch = "negative-return"
        next_rule = "exit-band" if floor <= ceiling else "empty-band"
    else:
        branch = "mean-test" if previous or len(ends) == 10 else "carry"
        next_rule = "needs-cycle" if held else "buy-below"
    return dict(
        monthEnd=ends[-1][0],
        threeMonth=levels[-1] / levels[-4] - 1,
        aboveMean=levels[-1] / (sum(levels[-10:]) / 10) - 1,
        branch=branch,
        nextRule=next_rule,
        floor=floor,
        ceiling=ceiling,
    )


def explain(report, symbol, cal):
    lock = PROTOCOLS[symbol]
    if report["protocol"] != lock:
        raise ValueError("Unexpected protocol")
    events = report["events"]
    n = next(
        (
            i + 1
            for i in range(len(events) - 1, -1, -1)
            if events[i]["phase"] == "close"
        ),
        0,
    )
    base = dict(version="etf-signal-evidence-1", symbol=symbol)
    if not n:
        return dict(base, close=None)
    close = events[n - 1]
    times = review_times(cal, close["date"])
    if times["nextOpenAt"] != close["nextOpenAt"]:
        raise ValueError("Signal names the wrong exchange opening")
    result = dict(
        base,
        close=close["date"],
        recordedAt=close["recordedAt"],
        **times,
        signal=close["signal"]
        and {
            "probability": close["signal"]["probability"],
            "targets": close["signal"]["targets"],
        },
    )
    if not close["signal"]:
        return result
    seed, _ = locked_inputs(lock)
    rows = [(d, v, v, 0, "") for d, v in seed["history"]] + observed_rows(events[:n])
    _, index = observations(rows)
    days = [r[0] for r in rows] + [times["nextOpenAt"][:10]]
    ends = [
        (d, float(v))
        for d, following, v in zip(days, days[1:], index)
        if d[:7] != following[:7]
    ]
    # One row per completed month and a virtual next month reproduces the frozen
    # state machine, including a carried gate several months after its last test.
    month_rows = [(d,) for d, v in ends] + [(days[-1],)]
    raw, gate = month_rules(month_rows, [v for d, v in ends] + [index[-1]])
    if int(gate[-1]) != close["signal"]["targets"]["trend"]:
        raise ValueError("Trend explanation disagrees with the recorded target")
    result["trend"] = trend_evidence(ends, index[-1], raw[-1], raw[-2], gate[-1])
    return result


if __name__ == "__main__":
    from exchange_calendars import get_calendar

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("ledger", type=Path)
    parser.add_argument("--symbol", choices=PROTOCOLS, required=True)
    parser.add_argument("--publish", action="store_true")
    args = parser.parse_args()
    report = json.loads(args.ledger.read_bytes())
    last_day = (
        report["events"][-1]["date"]
        if report["events"]
        else report["protocol"]["firstSignal"]
    )
    horizon = date.fromisoformat(last_day) + timedelta(days=65)
    cal = get_calendar(
        "XNYS", start=report["protocol"]["firstSignal"], end=horizon.isoformat()
    )
    evidence = explain(report, args.symbol, cal)
    data = (json.dumps(evidence, indent=2, allow_nan=False) + "\n").encode()
    if args.publish:
        path = args.ledger.with_name("signal-" + args.symbol.lower() + ".json")
        old = path.read_bytes() if path.exists() else None
        if data != old:
            publish_snapshot(
                path.name, data, old, f"Explain the recorded {args.symbol} close"
            )
    else:
        print(data.decode(), end="")
