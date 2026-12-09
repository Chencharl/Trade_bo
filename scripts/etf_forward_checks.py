"""Match each warning session to its official close and the next simulated opening."""

import json
from math import isclose
from pathlib import Path

from etf_session_reviews import fund_days
from spy_forward import ROOT
from spy_forward_ops import LEDGERS, REPO, bot_issue_titles, gh
from spy_forward_publish import publish_snapshot

LOCK = json.loads((ROOT / "research/etf-minute-forward.json").read_bytes())
START = LOCK["start"]
FILENAME = "minute-forward-checks.json"


def checked_open(action, held, op, protocol):
    order = op["orders"]["model"]
    side = order["side"]
    qty = order["shares"]
    if (
        side
        not in {
            "sell": {"sell"},
            "buy": {"buy"},
            "cash": {None},
            "hold": {None, "reinvest"},
            "missed": {None, "reinvest"},
        }[action]
    ):
        raise ValueError("Closing decision disagrees with opening order")
    if side:
        impact = op["price"] * protocol["slipBp"] / 10000
        expected = op["price"] + (-impact if side == "sell" else impact)
        valid = (
            qty > 0
            and (side != "sell" or (isclose(held, qty) and order["heldShares"] == 0))
            and (side != "buy" or held == 0)
            and (side != "reinvest" or held > 0)
            and isclose(order["fillPrice"], expected)
            and isclose(order["commission"], qty * expected * protocol["feeBp"] / 10000)
            and isclose(order["slippage"], qty * impact)
        )
    else:
        valid = (
            qty == order["commission"] == order["slippage"] == 0
            and order["fillPrice"] is None
        )
    if not valid or not isclose(
        order["heldShares"], held + (-qty if side == "sell" else qty), abs_tol=1e-8
    ):
        raise ValueError("Opening price, shares or costs differ")
    return dict(marketAt=op["marketAt"], recordedAt=op["recordedAt"], **order)


def checks(report, symbol):
    days = fund_days(report, symbol)
    result = {}
    for following in days.values():
        signal = following["signal"]
        day = signal["marketAt"][:10]
        if day < START:
            continue
        held = days[day]["open"]["orders"]["model"]["heldShares"]
        targets = signal["targets"]
        action = (
            "missed"
            if targets is None
            else (
                ("hold" if held else "buy")
                if targets["model"]
                else ("sell" if held else "cash")
            )
        )
        op = following["open"]
        if op and op["marketAt"] != signal["nextOpenAt"]:
            raise ValueError("Receipt from another opening")
        result[day] = dict(
            action=action,
            score=signal["probability"],
            marketAt=signal["marketAt"],
            recordedAt=signal["recordedAt"],
            nextOpenAt=signal["nextOpenAt"],
            fill=checked_open(action, held, op, report["protocol"]) if op else None,
        )
    return result


def run(directory):
    path = directory / FILENAME
    old = path.read_bytes() if path.exists() else None
    current = {
        s: checks(json.loads((directory / name).read_bytes()), s)
        for s, name in LEDGERS.items()
    }
    if old:
        prior = json.loads(old)
        if prior["version"] != LOCK["version"]:
            raise ValueError("Different warning contract")
        for s, records in prior["funds"].items():
            for d, record in records.items():
                for key, value in record.items():
                    if value is not None and value != current[s][d][key]:
                        raise ValueError("Published closing or opening receipt changed")
    data = (
        json.dumps(
            dict(version=LOCK["version"], funds=current),
            allow_nan=False,
            separators=(",", ":"),
        )
        + "\n"
    ).encode()
    if data != old:
        publish_snapshot(
            FILENAME,
            data,
            old,
            "Reconcile minute warnings with ETF closes and simulated openings",
        )
        path.write_bytes(data)


def notify(directory):
    from etf_signal_alerts import eastern

    path = directory / FILENAME
    if not path.exists():
        return
    records = json.loads(path.read_bytes())["funds"]
    messages = {}
    for file in (directory / "minute-forward").glob("????-??-??.json"):
        book = json.loads(file.read_bytes())
        day = book["day"]
        for symbol, f in book["funds"].items():
            check = records[symbol].get(day)
            if not check or not f["episodes"]:
                continue
            link = f"[Warning session](https://chencharl.github.io/Trade_bo/?session={day}#lab-open)"
            score = check["score"]
            messages[f"{symbol} warning review · {day} close"] = (
                f"Official close {eastern(check['marketAt'])}, recorded {eastern(check['recordedAt'])}. "
                f"Model decision: {check['action']}. Score {format(score,'.2%') if score is not None else 'unavailable'}. {link}"
            )
            fill = check["fill"]
            if fill is not None:
                details = (
                    f"{fill['side']} {fill['shares']:.6f} shares at ${fill['fillPrice']:.4f}. "
                    f"Commission ${fill['commission']:.4f}, slippage ${fill['slippage']:.4f}."
                    if fill["side"]
                    else "No simulated trade; shares and costs reconciled."
                )
                messages[f"{symbol} warning review · {day} next open"] = (
                    f"Opening {eastern(fill['marketAt'])}, recorded {eastern(fill['recordedAt'])}. {details} {link}"
                )
    if messages:
        known = bot_issue_titles()
        for title, body in messages.items():
            if title not in known:
                gh(
                    "api",
                    "--method",
                    "POST",
                    f"repos/{REPO}/issues",
                    "--input",
                    "-",
                    payload=dict(title=title, body=body, assignees=["Chencharl"]),
                )


if __name__ == "__main__":
    import argparse

    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("directory", type=Path)
    p.add_argument("--notify", action="store_true")
    a = p.parse_args()
    run(a.directory)
    if a.notify:
        notify(a.directory)
