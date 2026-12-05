"""Follow the recorded open, conditional closing threshold, closing decision and next paper sale."""

import argparse
import json
import math
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, ROUND_CEILING
from pathlib import Path

import numpy as np
from exchange_calendars import get_calendar

from etf_model_sales import model_sales
from etf_session_reviews import fund_days
from etf_stress import encoded, projected_scores
from spy_forward import PROTOCOLS, iso, locked_inputs, observed_rows
from spy_forward_ops import LEDGERS
from spy_forward_publish import git_blob, publish_snapshot

VERSION = "etf-observed-open-1"


def scan(open_price, score):
    # The exact receipt may carry sub-cent precision. Test it first, then cent prices below it.
    cents = Decimal(str(open_price)) * 100
    highest = int(cents.to_integral_value(rounding=ROUND_CEILING)) - 1
    lowest = int((cents * Decimal("0.80")).to_integral_value(rounding=ROUND_CEILING))
    prices = np.r_[open_price, np.arange(highest, lowest - 1, -1) / 100]
    scores = score(prices / open_price - 1)
    below = np.flatnonzero(scores < 0.5)
    crossing = None
    if below.size:
        i = int(below[0])
        crossing = dict(
            price=float(prices[i]),
            move=float(prices[i] / open_price - 1),
            score=float(scores[i]),
            precedingPrice=float(prices[i - 1]) if i else None,
            precedingScore=float(scores[i - 1]) if i else None,
        )
    return dict(
        flatScore=float(scores[0]), lowestPrice=float(prices[-1]), firstBelow=crossing
    )


def build(report, symbol, source, old, now):
    lock = PROTOCOLS[symbol]
    if report["protocol"] != lock:
        raise ValueError("Unexpected forward protocol")
    events = report["events"]
    if old and old["version"] == VERSION:
        count = old["observations"]
        if (
            old["symbol"] != symbol
            or count > len(events)
            or old["eventPrefix"] != git_blob(encoded(events[:count]))
        ):
            raise ValueError(
                "Saved opening decisions require an unchanged receipt prefix"
            )
    days = fund_days(report, symbol)
    sales = model_sales(report, days)
    if not days:
        raise ValueError("No matched sessions")
    cal = get_calendar(
        "XNYS",
        start=next(iter(days)),
        end=(date.fromisoformat(max(days)) + timedelta(days=20)).isoformat(),
    )
    seed, model = locked_inputs(lock)
    warm = [(d, v, v, 0, "") for d, v in seed["history"]]
    bars = warm + observed_rows(events)
    indices = {r[0]: i for i, r in enumerate(bars[len(warm) :], len(warm))}
    raw = {e["date"]: e for e in events if e["phase"] == "open"}
    closes = {e["date"]: e for e in events if e["phase"] == "close"}
    old_days = old["days"] if old and old["version"] == VERSION else {}
    result = {}
    for day, fund in days.items():
        prior = fund["signal"]
        open_at = iso(cal.session_open(day))
        close_at = iso(cal.session_close(day))
        following = iso(cal.session_open(cal.next_session(day)))
        if prior["nextOpenAt"] != open_at:
            raise ValueError("Unexpected exchange session")
        saved = old_days.get(day, {})
        item = dict(
            priorDay=prior["marketAt"][:10],
            openAt=open_at,
            closeAt=close_at,
            nextOpenAt=following,
            priorPrice=round(
                closes[prior["marketAt"][:10]]["level"] * lock["baseClose"] / 100, 6
            ),
            opening=None,
            closing=None,
            sale=sales.get(day),
        )
        result[day] = item
        op = fund["open"]
        if not op:
            continue
        opening = raw[day]
        prior_level = closes[item["priorDay"]]["level"]
        gap = opening["level"] / prior_level - 1
        div = opening["distribution"] / prior_level
        price = round(op["price"], 6)

        def score(changes):
            return projected_scores(
                bars[: indices[day]], model, np.full_like(changes, gap), changes, div
            )

        projection = saved.get("opening")
        if projection is None:
            projection = dict(
                price=price,
                gap=gap,
                distribution=round(
                    opening["distribution"] * lock["baseClose"] / 100, 6
                ),
                recordedAt=op["recordedAt"],
                preparedAt=now,
                shares=op["orders"]["model"]["heldShares"],
                **scan(price, score),
            )
        item["opening"] = projection
        cl = closes.get(day)
        if not cl:
            continue
        if saved.get("closing") is not None:
            item["closing"] = saved["closing"]
            continue
        if cl["nextOpenAt"] != following:
            raise ValueError("Closing signal for wrong opening")
        change = cl["level"] / opening["level"] - 1
        modeled = float(score(np.array([change]))[0])
        signal = cl["signal"]
        actual = signal["probability"] if signal else None
        agrees = (
            math.isclose(modeled, actual, rel_tol=0, abs_tol=1e-10)
            and int(modeled >= 0.5) == signal["targets"]["model"]
            if signal
            else None
        )
        held = projection["shares"] > 0
        action = (
            "missed"
            if not signal
            else ("hold" if held else "buy")
            if signal["targets"]["model"]
            else ("sell" if held else "cash")
        )
        item["closing"] = dict(
            price=round(cl["level"] * lock["baseClose"] / 100, 6),
            change=change,
            modeled=modeled,
            actual=actual,
            agrees=agrees,
            action=action,
            recordedAt=cl["recordedAt"],
        )
    return dict(
        version=VERSION,
        symbol=symbol,
        modelHash=lock["modelHash"],
        source=source,
        observations=len(events),
        eventPrefix=git_blob(encoded(events)),
        nextObservation=report["nextObservation"],
        days=result,
    )


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("ledger", type=Path)
    p.add_argument("--symbol", choices=LEDGERS, required=True)
    p.add_argument("--publish", action="store_true")
    a = p.parse_args()
    data = a.ledger.read_bytes()
    path = a.ledger.with_name("open-" + a.symbol.lower() + ".json")
    previous = path.read_bytes() if a.publish and path.exists() else None
    old = json.loads(previous) if previous else None
    source = git_blob(data)
    if old and old["version"] == VERSION and old["source"] == source:
        print("Opening monitor is current")
        return
    report = build(
        json.loads(data), a.symbol, source, old, iso(datetime.now(timezone.utc))
    )
    output = encoded(report)
    if a.publish:
        if old and (
            old["observations"] > report["observations"]
            or not old["days"].keys() <= report["days"].keys()
        ):
            raise ValueError("Cannot replace a newer monitor")
        publish_snapshot(
            path.name,
            output,
            previous,
            f"Update {a.symbol} opening thresholds and reconciled exits",
        )
    else:
        print(output.decode(), end="")


if __name__ == "__main__":
    main()
