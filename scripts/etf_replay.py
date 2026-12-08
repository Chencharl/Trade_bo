"""Replay only saved recovery prices. Reproduce a date offline or publish its research receipt."""

import argparse
import hashlib
import json
import math
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np

from etf_intraday import model_at_open, VERSION as TAPE_VERSION
from etf_sampling import archived_batches, scheduled, STEP, VERSION as AUDIT_VERSION
from etf_stress import encoded
from spy_forward import PROTOCOLS, iso
from spy_forward_ops import LEDGERS, NY
from spy_forward_publish import publish_snapshot

VERSION = "etf-recovery-replay-1"
stamp = datetime.fromisoformat


def observed_points(row, batches):
    points = [
        (at, price, score, b["at"])
        for b in batches
        for at, price, score, _ in b["points"]
        if score is not None
    ]
    if row and "batches" not in row and not row.get("historyArchived"):
        # Summary-only receipts preserve at most their first warning and latest score.
        for q in (row.get("first"), row.get("latest")):
            if q and q["score"] is not None:
                point = (q["at"], q["price"], q["score"], q["observedAt"])
                if point not in points:
                    points.append(point)
    return points


def alert_comparison(live, replay, opening):
    # The live policy can issue one first-breach alert per ETF per day.
    live_low = next((p[0] for p in live if p[2] < 0.5), None)
    lows = [p for p in replay if p[2] is not None and p[2] < 0.5]
    eligible = [p for p in lows if opening and stamp(p[0]) >= opening]
    return dict(
        replayBelow=len(lows),
        beforeOpeningBelow=len(lows) - len(eligible),
        extraFirstAlert=(
            None if opening is None else int(bool(eligible) and live_low is None)
        ),
        earlierCandidateAt=(
            eligible[0][0]
            if eligible and live_low and stamp(eligible[0][0]) < stamp(live_low)
            else None
        ),
    )


def build(directory, symbol, day, ledger, book, monitor):
    audit_bytes = (directory / f"sampling/{symbol.lower()}/{day}.json").read_bytes()
    audit = json.loads(audit_bytes)
    lock = PROTOCOLS[symbol]
    if (
        (audit["version"], audit["symbol"], audit["day"])
        != (AUDIT_VERSION, symbol, day)
        or book["version"] not in ("etf-intraday-1", TAPE_VERSION)
        or monitor["version"] != "etf-observed-open-1"
        or any(
            (src["symbol"], src["modelHash"]) != (symbol, lock["modelHash"])
            for src in (monitor, book)
        )
    ):
        raise ValueError("Different session or frozen model")
    start, end = map(stamp, (audit["openAt"], audit["closeAt"]))
    through = stamp(audit["checkedThrough"])
    if start.astimezone(NY).date().isoformat() != day or not start <= through <= end:
        raise ValueError("Invalid coverage clock")
    row = book["days"].get(day, {})
    observed = monitor["days"].get(day, {})
    for r in (row, observed):
        if r and (stamp(r["openAt"]), stamp(r["closeAt"])) != (start, end):
            raise ValueError("Session hours disagree")
    batches = (
        archived_batches(directory, book, day, start, end)
        if row.get("historyArchived")
        else row.get("batches", [])
    )
    live = observed_points(row, batches)
    for at, price, score, received in live:
        if not (
            start <= stamp(at) <= stamp(received) < end
            and stamp(received) <= through
            and math.isfinite(price)
            and price > 0
            and 0 <= score <= 1
        ):
            raise ValueError("Invalid live point")
    if any(stamp(a[0]) > stamp(b[0]) for a, b in zip(live, live[1:])):
        raise ValueError("Live point order changed")

    basis = model_at_open(ledger, symbol, day)
    opening = basis[2] if basis else None
    if opening and opening < start:
        raise ValueError("Opening receipt predates the session")
    raw = sorted(audit["recovered"].items(), key=lambda kv: stamp(kv[0]))
    slots = {iso(s) for s in scheduled(start, end)}
    for at, r in raw:
        if (
            at not in slots
            or not math.isfinite(r["price"])
            or r["price"] <= 0
            or min(stamp(r["receivedAt"]), through) < min(stamp(at) + STEP, end)
            or not re.fullmatch(r"[a-f0-9]{64}", r["digest"])
            or any(p["fresh"] for p in audit["polls"].get(at, []))
        ):
            raise ValueError("Recovery is outside a missed window")
    scores = (
        basis[1](np.array([r["price"] for _, r in raw], dtype=float))
        if raw and basis
        else [None] * len(raw)
    )
    replay = [
        (at, r["price"], float(v) if v is not None else None, r["receivedAt"])
        for (at, r), v in zip(raw, scores, strict=True)
    ]
    if any(p[2] is not None and not 0 <= p[2] <= 1 for p in replay):
        raise ValueError("Invalid replay score")
    close = observed.get("closing")
    if close:
        signal = next(
            (e for e in ledger["events"] if (e["date"], e["phase"]) == (day, "close")),
            None,
        )
        if (
            not signal
            or signal["recordedAt"] != close["recordedAt"]
            or stamp(close["recordedAt"]) < end
        ):
            raise ValueError("Unmatched closing receipt")
        actual = signal["signal"]
        if actual is None:
            if close["action"] != "missed" or close["actual"] is not None:
                raise ValueError("Missing official score")
        else:
            invested = observed["opening"]["shares"] > 0
            action = (
                ("hold" if invested else "buy")
                if actual["targets"]["model"]
                else ("sell" if invested else "cash")
            )
            if actual["probability"] != close["actual"] or action != close["action"]:
                raise ValueError("Different closing decision")
        close = {k: close[k] for k in ("actual", "action", "recordedAt")}
    return dict(
        version=VERSION,
        symbol=symbol,
        day=day,
        openAt=audit["openAt"],
        closeAt=audit["closeAt"],
        checkedThrough=audit["checkedThrough"],
        modelHash=lock["modelHash"],
        seedHash=lock["seedHash"],
        auditHash=hashlib.sha256(audit_bytes).hexdigest(),
        openingRecordedAt=iso(opening) if opening else None,
        live=live,
        replay=replay,
        comparison=alert_comparison(live, replay, opening),
        closing=close,
    )


def run(directory, symbol, days, publish):
    def read(file):
        return json.loads((directory / file).read_bytes())

    ledger, book, monitor = (
        read(f)
        for f in (
            LEDGERS[symbol],
            f"intraday-{symbol.lower()}.json",
            f"open-{symbol.lower()}.json",
        )
    )
    if not days:
        today = datetime.now(timezone.utc).astimezone(NY).date()
        days = [
            p.stem
            for p in sorted((directory / "sampling" / symbol.lower()).glob("*.json"))
            if (today - timedelta(days=6)).isoformat() <= p.stem <= today.isoformat()
        ]
    results = []
    for day in days:
        if datetime.strptime(day, "%Y-%m-%d").date().isoformat() != day:
            raise ValueError("Invalid session date")
        result = build(directory, symbol, day, ledger, book, monitor)
        if publish:
            name = f"replay/{symbol.lower()}/{day}.json"
            path = directory / name
            old = path.read_bytes() if path.exists() else None
            data = encoded(result)
            if old != data:
                if old:
                    prior = json.loads(old)
                    if stamp(prior["checkedThrough"]) > stamp(
                        result["checkedThrough"]
                    ) or (prior["closing"] and prior["closing"] != result["closing"]):
                        raise ValueError("Replay receipt regressed")
                publish_snapshot(
                    name, data, old, f"Replay {symbol} recovered prices for {day}"
                )
        results.append(result)
    return results


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("directory", type=Path)
    p.add_argument("--symbol", choices=LEDGERS, required=True)
    p.add_argument("--day", action="append")
    p.add_argument("--publish", action="store_true")
    a = p.parse_args()
    result = run(a.directory, a.symbol, a.day, a.publish)
    if not a.publish:
        print(json.dumps(result, allow_nan=False))
