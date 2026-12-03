"""Build continuous matched-account session and weekly reviews from verified ETF ledgers."""

import argparse
import json
import math
from collections import defaultdict
from datetime import date, datetime, timedelta
from pathlib import Path

from etf_equity_path import equity_path
from etf_launch_recap import (
    SIGNAL_DAY,
    TRADE_DAY,
    preserve,
    receipt_trades,
    signal_receipt,
    stamp,
)
from spy_forward import KEYS, PROTOCOLS, locked_inputs
from spy_forward_ops import LEDGERS, NY
from spy_forward_publish import git_blob, publish_snapshot
from spy_study import CAPITAL, replay

DAY_VERSION = "etf-session-1"
WEEK_VERSION = "etf-week-1"
INDEX_VERSION = "etf-review-index-1"
TERMS = ("etf", "position", "cost", "net", "vsHold")


def empty_fund():
    return {"signal": None, "open": None, "close": None}


def sessions(report, symbol):
    if report["protocol"] != PROTOCOLS[symbol]:
        raise ValueError("Unexpected ETF protocol")
    # Each verified close names its next XNYS session, including holidays and early closes.
    pairs = {}
    expected, phase = SIGNAL_DAY, "close"
    last_time = None
    for e in report["events"]:
        if e["date"] < SIGNAL_DAY or (e["date"] == SIGNAL_DAY and e["phase"] == "open"):
            continue
        at, observed = (
            datetime.fromisoformat(e[k]) for k in ("marketAt", "recordedAt")
        )
        if (
            (e["date"], e["phase"]) != (expected, phase)
            or at.astimezone(NY).date().isoformat() != expected
            or observed < at + timedelta(minutes=20)
            or (last_time and observed < last_time)
            or not math.isfinite(e["level"])
            or e["level"] <= 0
        ):
            raise ValueError("Out-of-order or invalid session receipt")
        last_time = observed
        if phase == "close":
            if expected != SIGNAL_DAY:
                pairs[expected]["close"] = e
            signal = signal_receipt(e)
            next_at = datetime.fromisoformat(signal["nextOpenAt"])
            day = next_at.astimezone(NY).date().isoformat()
            if expected == SIGNAL_DAY and day != TRADE_DAY:
                raise ValueError("Wrong shared launch session")
            pairs[day] = {"prior": e, "signal": signal, "open": None, "close": None}
            expected, phase = day, "open"
        else:
            if at != datetime.fromisoformat(pairs[expected]["signal"]["nextOpenAt"]):
                raise ValueError("Signal was for another opening")
            pairs[expected]["open"] = e
            phase = "close"
    return pairs


def fund_days(report, symbol):
    pairs = sessions(report, symbol)
    scale = report["protocol"]["baseClose"] / 100
    original = defaultdict(list)
    for order in report["fills"]:
        if order["date"] >= TRADE_DAY:
            original[order["date"]].append(order)
    result = {day: dict(empty_fund(), signal=p["signal"]) for day, p in pairs.items()}
    rows = [(SIGNAL_DAY, 100, 100, 0, "")]
    targets = {k: [] for k in KEYS}
    for day, p in pairs.items():
        e = p["open"]
        if not e:
            continue
        op = e["level"] * scale
        cl = p["close"]["level"] * scale if p["close"] else op
        rows.append((day, op, cl, e["distribution"] * scale, e["payable"]))
        result[day]["open"] = dict(
            **stamp(e),
            price=op,
            orders={},
            ledgerFills=receipt_trades(original.pop(day, []), e),
        )
        if p["close"]:
            result[day]["close"] = dict(
                **stamp(p["close"]), price=cl, change=cl / op - 1, accounts={}
            )
        signal = p["signal"]["targets"]
        targets["market"].append(1)
        for k in ("model", "trend"):
            history = targets[k]
            previous = history[-1] if history else 0
            history.append(signal[k] if signal is not None else previous)
    if original:
        raise ValueError("Trade without opening receipt")
    if len(rows) == 1:
        return result
    for k in ("market", "model", "trend"):
        _, marks, trades = replay(rows, 1, targets[k])
        by_date = {trade["date"]: trade for trade in trades}
        shares, wealth = 0.0, CAPITAL
        for i, (day, op, cl, div, _) in enumerate(rows[1:], 1):
            before = shares
            trade = by_date.get(day)
            qty = trade["quantity"] if trade else 0.0
            side = trade["side"] if trade else None
            shares = 0.0 if side == "sell" else shares + qty
            fee = trade["commission"] if trade else 0.0
            slip = trade["slippage"] if trade else 0.0
            fund = result[day]
            fund["open"]["orders"][k] = dict(
                side=side,
                shares=qty,
                heldShares=shares,
                fillPrice=trade["fill"] if trade else None,
                commission=fee,
                slippage=slip,
            )
            if fund["close"]:
                # Yesterday's shares own the overnight move and ex-date entitlement.
                # Today's post-trade shares own the open-to-close move.
                gross = before * (op - rows[i - 1][2] + div) + shares * (cl - op)
                net = marks[i - 1][1] - wealth
                if not math.isclose(
                    gross - fee - slip, net, rel_tol=1e-11, abs_tol=1e-7
                ):
                    raise ValueError("Daily P&L does not reconcile with the simulator")
                accounts = fund["close"]["accounts"]
                market = gross if k == "market" else accounts["market"]["etf"]
                vs_hold = 0.0 if k == "market" else net - accounts["market"]["net"]
                accounts[k] = dict(
                    etf=market,
                    position=gross - market,
                    cost=-fee - slip,
                    net=net,
                    vsHold=vs_hold,
                )
            wealth = marks[i - 1][1]
    return result


def monday(day):
    d = date.fromisoformat(day)
    return (d - timedelta(days=d.weekday())).isoformat()


def build(reports):
    per_fund = {s: fund_days(reports[s], s) for s in LEDGERS}
    groups = defaultdict(list)
    dates = sorted({TRADE_DAY}.union(*[set(d) for d in per_fund.values()]))
    for day in dates:
        funds = {s: d.get(day, empty_fund()) for s, d in per_fund.items()}
        prior = {
            datetime.fromisoformat(f["signal"]["marketAt"])
            .astimezone(NY)
            .date()
            .isoformat()
            for f in funds.values()
            if f["signal"]
        }
        if len(prior) > 1:
            raise ValueError("Funds disagree on prior session")
        difference = None
        if all(f["close"] for f in funds.values()):
            a, b = [funds[s]["close"]["accounts"] for s in ("SPY", "VTI")]
            difference = {
                k: {term: b[k][term] - a[k][term] for term in TERMS} for k in KEYS
            }
        groups[monday(day)].append(
            dict(
                version=DAY_VERSION,
                tradeDay=day,
                signalDay=next(iter(prior), SIGNAL_DAY),
                capital=CAPITAL,
                funds=funds,
                difference=difference,
            )
        )
    weeks = {}
    for week, days in groups.items():
        closed = [d for d in days if d["difference"] is not None]
        totals = None
        if closed:
            totals = {}
            for view in ("gap", "SPY", "VTI"):
                values = [
                    d["difference"]
                    if view == "gap"
                    else d["funds"][view]["close"]["accounts"]
                    for d in closed
                ]
                totals[view] = {
                    k: {term: math.fsum(v[k][term] for v in values) for term in TERMS}
                    for k in KEYS
                }
        weeks[week] = dict(
            version=WEEK_VERSION,
            week=week,
            days=days,
            commonCloses=[d["tradeDay"] for d in closed],
            totals=totals,
        )
    return weeks


def encoded(obj):
    return (json.dumps(obj, separators=(",", ":"), allow_nan=False) + "\n").encode()


def save_archive(directory, reports, publish=False):
    weeks = build(reports)
    path_data = encoded(equity_path(weeks, reports))
    directory.mkdir(parents=True, exist_ok=True)

    def write(name, data):
        path = directory / name
        old = path.read_bytes() if path.exists() else None
        if old == data:
            return
        if publish:
            publish_snapshot("reviews/" + name, data, old, "Update ETF session reviews")
        else:
            path.write_bytes(data)

    index = {"version": INDEX_VERSION, "weeks": [], "ready": 0, "latest": TRADE_DAY}
    prior_index = directory / "index.json"
    if (
        prior_index.exists()
        and not {w["week"] for w in json.loads(prior_index.read_bytes())["weeks"]}
        <= weeks.keys()
    ):
        raise ValueError("Cannot remove published weeks")
    for week, report in weeks.items():
        name = week + ".json"
        path = directory / name
        days = report["days"]
        if path.exists():
            new = {d["tradeDay"]: d for d in days}
            for previous in json.loads(path.read_bytes())["days"]:
                preserve(previous, new[previous["tradeDay"]])
        data = encoded(report)
        write(name, data)
        index["weeks"].append(
            dict(week=week, blob=git_blob(data), dates=[d["tradeDay"] for d in days])
        )
        for d in days:
            for f in d["funds"].values():
                index["ready"] += sum(v is not None for v in f.values())
                if f["open"]:
                    index["latest"] = d["tradeDay"]
    write("path.json", path_data)
    index["pathBlob"] = git_blob(path_data)
    # Publish the index last; it selects one immutable Git blob per week.
    write("index.json", encoded(index))


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("ledgers", type=Path)
    p.add_argument("--publish", action="store_true")
    p.add_argument("--output", type=Path)
    a = p.parse_args()
    if a.publish and a.output:
        p.error("Use the data checkout for publication")
    for lock in PROTOCOLS.values():
        locked_inputs(lock)
    reports = {
        s: json.loads((a.ledgers / name).read_bytes()) for s, name in LEDGERS.items()
    }
    save_archive(a.output or a.ledgers / "reviews", reports, a.publish)
