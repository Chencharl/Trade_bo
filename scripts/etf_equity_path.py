"""Closing account values and open-to-open cash intervals for the matched ETF reviews."""

import math

from spy_forward import KEYS
from spy_study import CAPITAL

VERSION = "etf-path-1"
ACTIVE = ("model", "trend")


def check(actual, expected):
    if not math.isclose(actual, expected, rel_tol=1e-10, abs_tol=1e-7):
        raise ValueError("ETF path and daily accounts do not reconcile")


def add_move(spell, market_gain):
    spell["avoided"] += max(0, -market_gain)
    spell["missed"] += max(0, market_gain)


def mark_spell(spell, day, phase, gap, initial_gap):
    spell.update(through=day, phase=phase, net=gap - initial_gap)
    check(
        spell["net"],
        spell["avoided"]
        - spell["missed"]
        - spell["commission"]
        - spell["slippage"]
        + spell["holdCosts"],
    )


def fund_path(symbol, report, days):
    scale = report["protocol"]["baseClose"] / 100
    dividends = {
        e["date"]: e["distribution"] * scale
        for e in report["events"]
        if e["phase"] == "open"
    }
    marks, spells = [], []
    values, peaks = dict.fromkeys(KEYS, CAPITAL), dict.fromkeys(KEYS, CAPITAL)
    shares = dict.fromkeys(KEYS, 0.0)
    last_price = None
    active = {}
    for review in days:
        day, fund = review["tradeDay"], review["funds"][symbol]
        opening, closing = fund["open"], fund["close"]
        if opening is None:
            continue
        op = opening["price"]
        overnight = (
            (op - last_price + dividends[day]) if last_price is not None else 0.0
        )
        orders = opening["orders"]
        costs = {k: o["commission"] + o["slippage"] for k, o in orders.items()}
        before = {k: values[k] + shares[k] * overnight for k in KEYS}
        after = {k: before[k] - costs[k] for k in KEYS}
        for k in ACTIVE:
            order = orders[k]
            if k in active:
                # The overnight leg belongs to a spell already open at yesterday's close.
                add_move(active[k][0], shares["market"] * overnight)
            elif order["side"] == "sell" or (not marks and order["heldShares"] == 0):
                spell = dict(
                    rule=k,
                    start=day,
                    initial=order["side"] != "sell",
                    buy=None,
                    avoided=0.0,
                    missed=0.0,
                    commission=0.0,
                    slippage=0.0,
                    holdCosts=0.0,
                )
                spells.append(spell)
                active[k] = spell, before[k] - before["market"]
            if k in active:
                spell, start_gap = active[k]
                spell["commission"] += order["commission"]
                spell["slippage"] += order["slippage"]
                spell["holdCosts"] += costs["market"]
                mark_spell(spell, day, "open", after[k] - after["market"], start_gap)
                if order["heldShares"] > 0:
                    spell["buy"] = day
                    del active[k]
        shares = {k: orders[k]["heldShares"] for k in KEYS}
        mark = dict(date=day, close=None)
        marks.append(mark)
        if closing is None:
            continue
        move = closing["price"] - op
        drawdowns = {}
        for k in KEYS:
            values[k] += closing["accounts"][k]["net"]
            check(values[k], after[k] + shares[k] * move)
            peaks[k] = max(peaks[k], values[k])
            drawdowns[k] = values[k] / peaks[k] - 1
        mark["close"] = dict(value=values.copy(), drawdown=drawdowns)
        for k, (spell, start_gap) in active.items():
            add_move(spell, shares["market"] * move)
            mark_spell(spell, day, "close", values[k] - values["market"], start_gap)
        last_price = closing["price"]
    return dict(marks=marks, spells=spells)


def equity_path(weeks, reports):
    days = [day for w in weeks.values() for day in w["days"]]
    return dict(
        version=VERSION,
        capital=CAPITAL,
        funds={s: fund_path(s, reports[s], days) for s in ("SPY", "VTI")},
    )
