"""Build the December 3–4, 2026 ET recap from the two published receipt ledgers."""

import argparse
import json
import math
from datetime import datetime, timedelta
from pathlib import Path

from spy_forward import KEYS, PROTOCOLS, locked_inputs
from spy_forward_ops import LEDGERS, NY
from spy_forward_publish import publish_snapshot
from spy_study import CAPITAL, replay

SIGNAL_DAY = "2026-12-03"
TRADE_DAY = "2026-12-04"
VERSION = "etf-launch-recap-1"
FILENAME = "recap-2026-12-04.json"


def event_at(report, day, phase):
    events = [e for e in report["events"] if (e["date"], e["phase"]) == (day, phase)]
    if len(events) > 1:
        raise ValueError("Duplicate session receipt")
    if not events:
        return None
    event = events[0]
    expected = datetime.fromisoformat(
        day + ("T09:30" if phase == "open" else "T16:00")
    ).replace(tzinfo=NY)
    if (
        datetime.fromisoformat(event["marketAt"]) != expected
        or datetime.fromisoformat(event["recordedAt"])
        < expected + timedelta(minutes=20)
        or not math.isfinite(event["level"])
        or event["level"] <= 0
    ):
        raise ValueError("Invalid market receipt")
    return event


def stamp(e):
    if e["run"] is not None and not (
        isinstance(e["run"], str) and e["run"].isascii() and e["run"].isdigit()
    ):
        raise ValueError("Invalid public run ID")
    return {k: e[k] for k in ("marketAt", "recordedAt", "run")}


def receipt_trades(fills, opening):
    trades = []
    for f in fills:
        if (
            f["rule"] not in KEYS
            or f["side"] not in ("buy", "sell", "reinvest")
            or not opening
            # Fills inherit provenance from the opening event; the ledger stores
            # the run ID on that event and the two receipt timestamps on each fill.
            or any(f[k] != opening[k] for k in ("date", "marketAt", "recordedAt"))
            or ("run" in f and f["run"] != opening["run"])
            or not all(
                math.isfinite(f[k]) and f[k] >= 0
                for k in ("shares", "fillPrice", "commission", "slippage")
            )
            or f["shares"] <= 0
            or f["fillPrice"] <= 0
        ):
            raise ValueError("Invalid original fill")
        trades.append(
            {
                k: f[k]
                for k in (
                    "rule",
                    "side",
                    "shares",
                    "fillPrice",
                    "commission",
                    "slippage",
                )
            }
        )
    return trades


def signal_receipt(signal):
    saved = signal["signal"]
    if saved is not None and (
        not (0 <= saved["probability"] <= 1)
        or any(saved["targets"][k] not in (0, 1) for k in KEYS)
    ):
        raise ValueError("Invalid recorded target or model score")
    next_open = datetime.fromisoformat(signal["nextOpenAt"])
    on_time = (
        datetime.fromisoformat(signal["recordedAt"]).astimezone(NY).date().isoformat()
        == signal["date"]
    )
    if (
        next_open.astimezone(NY).date().isoformat() <= signal["date"]
        or on_time != (saved is not None)
        or (
            saved is not None
            and datetime.fromisoformat(signal["recordedAt"]) >= next_open
        )
    ):
        raise ValueError("Invalid signal publication time")
    return dict(
        **stamp(signal),
        nextOpenAt=signal["nextOpenAt"],
        probability=saved["probability"] if saved else None,
        targets={k: saved["targets"][k] for k in ("model", "trend")} if saved else None,
    )


def fund_review(report, symbol):
    protocol = PROTOCOLS[symbol]
    if report["protocol"] != protocol:
        raise ValueError("Wrong ledger or trading rules")
    signal = event_at(report, SIGNAL_DAY, "close")
    opening = event_at(report, TRADE_DAY, "open")
    close = event_at(report, TRADE_DAY, "close")
    original = receipt_trades(
        (f for f in report["fills"] if f["date"] == TRADE_DAY), opening
    )
    result = {"signal": None, "open": None, "close": None}
    if not signal:
        if opening or close:
            raise ValueError("Missing signal receipt")
        return result
    if datetime.fromisoformat(signal["nextOpenAt"]) != datetime(
        2026, 12, 4, 9, 30, tzinfo=NY
    ):
        raise ValueError("Invalid launch open")
    result["signal"] = signal_receipt(signal)
    saved = signal["signal"]
    if not opening:
        if close:
            raise ValueError("Missing opening print")
        return result
    if datetime.fromisoformat(opening["recordedAt"]) < datetime.fromisoformat(
        signal["recordedAt"]
    ):
        raise ValueError("Out-of-order observation")
    scale = protocol["baseClose"] / 100
    op = opening["level"] * scale
    mark = close["level"] * scale if close else op
    # Only the opening receipt is needed to reconstruct trades. Withhold P&L until the close is recorded.
    rows = [
        (SIGNAL_DAY, op, op, 0, ""),
        (TRADE_DAY, op, mark, opening["distribution"] * scale, opening["payable"]),
    ]
    orders, pnl = {}, {}
    for k in KEYS:
        target = 1 if k == "market" else saved["targets"][k] if saved else 0
        stats, _, fills = replay(rows, 1, [target])
        trade = fills[0] if fills else None
        orders[k] = dict(
            shares=trade["quantity"] if trade else 0.0,
            fillPrice=trade["fill"] if trade else None,
            commission=stats["commission"],
            slippage=stats["slippage"],
        )
        pnl[k] = stats["ending"] - CAPITAL
    result["open"] = dict(
        **stamp(opening), price=op, orders=orders, ledgerFills=original
    )
    if close:
        if datetime.fromisoformat(close["recordedAt"]) < datetime.fromisoformat(
            opening["recordedAt"]
        ):
            raise ValueError("Close predates opening receipt")
        move = mark - op
        market = orders["market"]["shares"] * move
        accounts = {}
        for k, order in orders.items():
            position = (order["shares"] - orders["market"]["shares"]) * move
            cost = -order["commission"] - order["slippage"]
            if not math.isclose(
                market + position + cost, pnl[k], abs_tol=1e-8, rel_tol=1e-12
            ):
                raise ValueError("First-day attribution disagrees with closing wealth")
            accounts[k] = dict(
                etf=market,
                position=position,
                cost=cost,
                net=pnl[k],
                vsHold=pnl[k] - pnl["market"],
            )
        result["close"] = dict(
            **stamp(close), price=mark, change=mark / op - 1, accounts=accounts
        )
    return result


def recap(reports):
    funds = {symbol: fund_review(reports[symbol], symbol) for symbol in LEDGERS}
    difference = None
    if all(f["close"] for f in funds.values()):
        spy, vti = (funds[s]["close"]["accounts"] for s in ("SPY", "VTI"))
        difference = {
            k: {
                term: vti[k][term] - spy[k][term]
                for term in ("etf", "position", "cost", "net", "vsHold")
            }
            for k in KEYS
        }
    return dict(
        version=VERSION,
        signalDay=SIGNAL_DAY,
        tradeDay=TRADE_DAY,
        capital=CAPITAL,
        funds=funds,
        difference=difference,
    )


def preserve(previous, current):
    for field in ("version", "capital", "signalDay", "tradeDay"):
        if previous[field] != current[field]:
            raise ValueError("Recap contract changed")
    for s in LEDGERS:
        for k, value in previous["funds"][s].items():
            if value is not None and current["funds"][s][k] != value:
                raise ValueError("Previously published recap phase changed")
    if (
        previous["difference"] is not None
        and current["difference"] != previous["difference"]
    ):
        raise ValueError("Final recap changed")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--publish", action="store_true")
    args = parser.parse_args()
    for lock in PROTOCOLS.values():
        locked_inputs(lock)
    current = recap(
        {
            s: json.loads((args.directory / name).read_bytes())
            for s, name in LEDGERS.items()
        }
    )
    data = (json.dumps(current, separators=(",", ":"), allow_nan=False) + "\n").encode()
    if not args.publish:
        print(data.decode(), end="")
        return
    path = args.directory / FILENAME
    old = path.read_bytes() if path.exists() else None
    if old:
        preserve(json.loads(old), current)
    if old != data:
        publish_snapshot(FILENAME, data, old, "Update December 3–4 ETF launch recap")
    print(
        "Published phases:",
        {
            s: [k for k, v in f.items() if v is not None]
            for s, f in current["funds"].items()
        },
    )


if __name__ == "__main__":
    main()
