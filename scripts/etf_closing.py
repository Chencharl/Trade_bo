"""Exchange-close retries and handover. No historical data enter this path."""

import copy
import json
import math
from datetime import datetime, timedelta
from http.client import HTTPException
from urllib.error import HTTPError

from etf_store import BATCH, MINUTE, validate
from spy_forward import iso

VERSION = "etf-closing-1"
NORMAL = (8, 24, 41, 53)
SLOTS = {
    "primary": (2, 8, 16, 24, 33, 41, 49, 54, 58),
    "backup": (4, 11, 19, 27, 35, 43, 51, 55, 58),
}
# Different cache keys on the same Yahoo feed. These are not independent sources.
ROUTES = (("query1", False), ("query2", True), ("query1", True), ("query2", False))
GRACE = timedelta(seconds=15)
stamp = datetime.fromisoformat


def floor(now):
    return now.replace(second=0, microsecond=0)


def in_tail(at, end):
    return end - BATCH * MINUTE < at <= end


def wake(now, end, role):
    minute = floor(now)
    for at in (minute, minute + MINUTE):
        slots = SLOTS.get(role, NORMAL) if in_tail(at, end) else NORMAL
        for second in slots:
            candidate = at + timedelta(seconds=second)
            if candidate > now:
                return min(candidate, end + MINUTE)
    raise RuntimeError("No next poll")


def request(now, session, role):
    target = floor(now)
    slots = SLOTS[role]
    attempt = max(0, sum(t <= now.second for t in slots) - 1)
    host, bounded = ROUTES[(attempt + (role == "backup")) % len(ROUTES)]
    budget = (target + MINUTE - now).total_seconds()
    return dict(
        host=host,
        window=(session[0], target) if bounded else None,
        timeout=min(3.0, max(0.1, budget - 0.15)),
    )


def collect(symbol, session, role, started, fetch, prices, clock):
    """Try once per scheduled slot. A valid but stale HTTP 200 must not stop retries."""
    target = floor(started)
    options = request(started, session, role)
    reason = "invalid"
    received = None
    data = {
        "version": VERSION,
        "role": role,
        "symbol": symbol,
        "target": iso(target),
        "host": options["host"],
        "query": "window" if options["window"] else "day",
    }
    try:
        chart, digest = fetch(symbol, **options)
        received = clock()
        if not target <= received < target + MINUTE:
            reason = "deadline"
            return None
        through = chart["meta"]["regularMarketTime"]
        data["feedLagSeconds"] = int(target.timestamp() - through)
        label = int((target - MINUTE).timestamp())
        data["hasBar"] = label in chart["timestamp"]
        if through < target.timestamp():
            reason = "clock_behind"
            return None
        if through > received.timestamp():
            reason = "clock_ahead"
            return None
        stamps = chart["timestamp"]
        quotes = chart["indicators"]["quote"][0]
        volumes = dict(zip(stamps, quotes["volume"], strict=True))
        if label not in volumes:
            reason = "row_missing"
            return None
        volume = volumes[label]
        if not volume or not math.isfinite(volume) or volume <= 0:
            reason = "no_volume"
            return None
        # The last regular bar is labelled one minute BEFORE the bell.
        # Ignore the 16:00 trade tick, even if its price differs.
        points = prices(chart, symbol, (session[0], session[1] + MINUTE), received)
        for at, price, kind in reversed(points):
            if kind == "minute" and at == target:
                reason = "accepted"
                return received, (at, price), digest
        reason = "close_missing"
    except HTTPError as exc:
        reason = f"http_{exc.code}"
    except (
        OSError,
        HTTPException,
        ValueError,
        TypeError,
        IndexError,
        KeyError,
        OverflowError,
    ) as exc:
        reason = type(exc).__name__
    finally:
        # Emit only timing and bounded status fields, never URLs, headers or bodies.
        at = received or clock()
        data.update(
            status=reason,
            started=iso(started),
            received=iso(at),
            elapsedMs=round((at - started).total_seconds() * 1000),
        )
        print("Close poll", json.dumps(data, separators=(",", ":")), flush=True)
    return None


def missing(book):
    """Check the last batch on the exchange clock, including the unscored bell."""
    end = stamp(book["closeAt"])
    due = {iso(end - i * MINUTE) for i in range(BATCH)}
    gaps = {}
    for s, f in book["funds"].items():
        eligible = stamp(f["receipt"]) if f["receipt"] else end
        hits = {p["at"] for p in f["bars"]}
        hits.update(
            p["at"]
            for p in f.get("priceOnly", [])
            if stamp(p["at"]) == end or stamp(p["at"]) < eligible
        )
        gaps[s] = sorted(due - hits)
    return gaps


def offer(proposal, sealed, role, now):
    """Exchange timely tail receipts without sealing an incomplete batch."""
    end = stamp(proposal["closeAt"])
    funds = {}
    for s, f in proposal["funds"].items():
        part = {"receipt": f["receipt"], "seen": f["seen"]}
        for k in ("bars", "priceOnly"):
            part[k] = [
                p
                for p in f.get(k, [])
                if stamp(p["at"]) > sealed and in_tail(stamp(p["at"]), end)
            ]
        part["ranges"] = {
            p["at"]: f["ranges"][p["at"]]
            for p in part["bars"]
            if p["at"] in f.get("ranges", {})
        }
        funds[s] = part
    return {"version": VERSION, "at": iso(now), "role": role, "funds": funds}


def combine(public, direct, now):
    """Prefer a previously offered receipt. Fill only missing, unsealed minutes."""
    draft = public.get("closingOffer")
    if draft is None:
        return direct
    end = stamp(public["closeAt"])
    sealed = stamp(public["sealedThrough"])
    if (
        set(draft) != {"version", "role", "at", "funds"}
        or draft["version"] != VERSION
        or draft["role"] not in SLOTS
        or not end + MINUTE <= stamp(draft["at"]) <= now
    ):
        raise ValueError("Invalid closing handover")
    validate({**public, "funds": draft["funds"], "batches": []})
    result = copy.deepcopy(direct)
    for s, part in draft["funds"].items():
        if set(part) != {"receipt", "seen", "bars", "priceOnly", "ranges"}:
            raise ValueError("Unexpected handover fields")
        f = result["funds"][s]
        if part["receipt"]:
            if f["receipt"] and f["receipt"] != part["receipt"]:
                raise ValueError("Closing receipt mismatch")
            f["receipt"] = part["receipt"]
            f["seen"] = min(part["seen"], f["seen"] or part["seen"])
        points = [p for k in ("bars", "priceOnly") for p in part[k]]
        if any(
            not in_tail(stamp(p["at"]), end)
            or stamp(p["at"]) <= sealed
            or stamp(p["observedAt"]) > stamp(draft["at"])
            for p in points
        ):
            raise ValueError("Invalid handover minute")
        # In an unsealed batch prefer an eligible live score over a receipt
        # from a collector that had not acquired its opening basis yet.
        scored = {p["at"] for p in f["bars"]}
        existing = {p["at"] for p in part["bars"]} | {
            p["at"] for p in part["priceOnly"] if p["at"] not in scored
        }
        for k in ("bars", "priceOnly"):
            f[k] = sorted(
                [p for p in f.get(k, []) if p["at"] not in existing]
                + [p for p in part[k] if p["at"] in existing],
                key=lambda p: p["at"],
            )
        merged = (
            {k: v for k, v in f.get("ranges", {}).items() if k not in existing}
            if public.get("calibration") == direct.get("calibration")
            else {}
        )
        merged.update(part["ranges"])
        f["ranges"] = merged
    if "calibration" in public:
        result["calibration"] = public["calibration"]
    validate(result)
    return result
