"""Check the latest opening using the previous close, shares, dividends and the actual fills."""

import argparse
import json
import math
from pathlib import Path

from spy_forward import KEYS, summarize
from spy_forward_source import NY
from datetime import datetime


def equal(a, b):
    if not math.isclose(a, b, abs_tol=1e-7, rel_tol=1e-10):
        raise ValueError("Opening reconciliation mismatch")


def quantity(order):
    return -order["shares"] if order["side"] == "sell" else order["shares"]


def check(r):
    events, p = r["events"], r["protocol"]
    idx = next(
        (i for i in range(len(events) - 1, -1, -1) if events[i]["phase"] == "open"),
        None,
    )
    if idx is None:
        return "No opening receipt yet."
    e = events[idx]
    prior = events[idx - 1] if idx else None
    scale = p["baseClose"] / 100
    op = e["level"] * scale
    prev_px = prior["level"] * scale if prior else op
    previous = summarize(events[:idx], p)["accounts"]
    day = e["date"]
    stamp = (
        datetime.fromisoformat(e["recordedAt"])
        .astimezone(NY)
        .strftime("%Y-%m-%d %H:%M:%S ET")
    )
    symbol = p.get("symbol", "SPY")
    lines = [
        f"## {symbol} opening check · {day} (ET)",
        "",
        f"{symbol} opened at ${op:,.2f}. Opening price recorded {stamp}.",
        "",
        "| Account | Simulated trade | Commission | Slippage | Net opening balance |",
        "| --- | --- | ---: | ---: | ---: |",
    ]
    labels = {
        "model": "Neural model",
        "trend": "Trend filter",
        "market": "Hold " + symbol,
    }
    balances = {}
    opening_parts = {}
    for k in KEYS:
        old = previous[k]
        shares = math.fsum(
            quantity(f) for f in r["fills"] if f["rule"] == k and f["date"] < day
        )
        price_move = shares * (op - prev_px)
        dividend = shares * e["distribution"] * scale
        nav = old["ending"] + price_move + dividend
        today = [f for f in r["fills"] if f["rule"] == k and f["date"] == day]
        fee = slip = 0.0
        trades = []
        for f in today:
            qty = f["shares"]
            side = f["side"]
            if (
                side not in ("sell", "buy", "reinvest")
                or qty <= 0
                or (f["marketAt"], f["recordedAt"]) != (e["marketAt"], e["recordedAt"])
            ):
                raise ValueError("Invalid opening fill")
            equal(f["openPrice"], op)
            equal(
                f["fillPrice"],
                op * (1 + (-1 if side == "sell" else 1) * p["slipBp"] / 10000),
            )
            equal(f["notional"], qty * f["fillPrice"])
            commission = qty * f["fillPrice"] * p["feeBp"] / 10000
            impact = qty * abs(f["fillPrice"] - op)
            equal(commission, f["commission"])
            equal(impact, f["slippage"])
            fee += commission
            slip += impact
            shares += quantity(f)
            trades.append(f"{side} {qty:.4f} at ${f['fillPrice']:,.2f}")
        if k == "market":
            target = int(day >= p["firstOpen"])
        else:
            target = (
                prior["signal"]["targets"][k]
                if prior and prior["signal"]
                else old["target"]
            )
        if int(shares > 1e-8) != target or target != r["accounts"][k]["target"]:
            raise ValueError("Opening holdings disagree with the saved instruction")
        opening_parts[k] = (old["ending"], price_move, dividend, -fee, -slip)
        balances[k] = nav - fee - slip
        mark = events[-1]["level"] * scale
        equal(balances[k] + shares * (mark - op), r["accounts"][k]["ending"])
        equal(old["fees"] + fee + slip, r["accounts"][k]["fees"])
        trade = ", ".join(trades) or "No trade"
        lines.append(
            f"| {labels[k]} | {trade} | ${fee:,.2f} | ${slip:,.2f} | ${balances[k]:,.2f} |"
        )
    lines += [
        "",
        "Model minus trend at the open: ${:+,.2f}. Model minus holding {symbol}: ${:+,.2f}.".format(
            balances["model"] - balances["trend"],
            balances["model"] - balances["market"],
            symbol=symbol,
        ),
    ]
    lines += [
        "",
        f"| Versus holding {symbol} | Prior close gap | Overnight price | Dividend | Commission | Slippage | Net opening gap |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]
    for k in ("model", "trend"):
        parts = [a - b for a, b in zip(opening_parts[k], opening_parts["market"])]
        gap = balances[k] - balances["market"]
        equal(math.fsum(parts), gap)
        cells = [f"{n:+,.2f}" if abs(n) >= 0.005 else "0.00" for n in [*parts, gap]]
        lines.append(f"| {labels[k]} | " + " | ".join(cells) + " |")
    if events[-1]["phase"] == "close":
        next_open = (
            datetime.fromisoformat(events[-1]["nextOpenAt"])
            .astimezone(NY)
            .strftime("%Y-%m-%d %H:%M ET")
        )
        lines += ["", f"The following opening ({next_open}) is pending."]
    return "\n".join(lines)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("ledger", type=Path)
    args = parser.parse_args()
    print(check(json.loads(args.ledger.read_bytes())))
