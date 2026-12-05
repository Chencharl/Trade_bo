"""Notify the owner of changes in the matched paper accounts and check their actual opening receipts."""

import argparse
from datetime import datetime
from math import isclose

from etf_model_sales import model_sales
from etf_session_reviews import fund_days
from spy_forward_ops import LEDGERS, NY, REPO, bot_issue_titles, gh, read_public

BASELINE_CLOSE = "2026-12-04"
LAB = "https://chencharl.github.io/Trade_bo/#lab-etf-reviews"
NAMES = {"model": "Model", "trend": "Trend filter"}


def eastern(stamp):
    return datetime.fromisoformat(stamp).astimezone(NY).strftime("%Y-%m-%d %H:%M %Z")


def fill_line(key, target, opening, protocol, before):
    order = opening["orders"][key]
    price, qty, fill = opening["price"], order["shares"], order["fillPrice"]
    side = "buy" if target else "sell"
    impact = price * protocol["slipBp"] / 10000
    valid = (
        order["side"] == side
        and qty > 0
        and fill is not None
        and isclose(fill, price + (impact if target else -impact))
        and isclose(
            order["commission"], qty * fill * protocol["feeBp"] / 10000, abs_tol=1e-8
        )
        and isclose(order["slippage"], qty * impact, abs_tol=1e-8)
        and (
            isclose(before, 0, abs_tol=1e-8) and isclose(order["heldShares"], qty)
            if target
            else isclose(qty, before) and isclose(order["heldShares"], 0, abs_tol=1e-8)
        )
    )
    if not valid:
        return f"- {NAMES[key]}: discrepancy. The recorded order does not reconcile with the expected {side}."
    return (
        f"- {NAMES[key]}: {side} {qty:.6f} shares at ${fill:.4f}; "
        f"commission ${order['commission']:.4f}, slippage ${order['slippage']:.4f}."
    )


def notices(report, symbol):
    previous = {"model": 0, "trend": 0}
    holdings = dict.fromkeys(NAMES, 0.0)
    messages = {}
    days = fund_days(report, symbol)
    try:
        sales = model_sales(report, days)
    except ValueError:
        sales = {}
    for fund in days.values():
        signal, opening = fund["signal"], fund["open"]
        targets = signal["targets"]
        day = signal["marketAt"][:10]
        changed = [
            k for k in NAMES if targets is not None and targets[k] != previous[k]
        ]
        if changed and day > BASELINE_CLOSE:
            lines = [
                f"Paper signal at {eastern(signal['marketAt'])}, recorded {eastern(signal['recordedAt'])}.",
                f"Scheduled opening: {eastern(signal['nextOpenAt'])}.",
                "",
            ]
            for k in changed:
                action = "buy back" if targets[k] else "sell to cash"
                lines.append(f"- {NAMES[k]}: {action}.")
            lines.append(
                f"\nModel score {signal['probability']:.2%}; holding cutoff 50%."
            )
            if "model" in changed:
                lines.append(
                    f"[Observed opening and closing score](https://chencharl.github.io/Trade_bo/?session={day}#lab-open)"
                )
            messages[f"{symbol} paper signal · {day} close"] = "\n".join(lines)
            if opening:
                lines = [
                    f"Signal from {eastern(signal['marketAt'])}. Paper fills at {eastern(opening['marketAt'])}, "
                    f"recorded {eastern(opening['recordedAt'])}. Opening reference ${opening['price']:.4f}.",
                    "",
                ]
                lines.extend(
                    fill_line(k, targets[k], opening, report["protocol"], holdings[k])
                    for k in changed
                )
                if "model" in changed and not targets["model"]:
                    sale = sales.get(day)
                    if sale:
                        lines.append(
                            f"Model position since {sale['entry']}: net P&L ${sale['positionNet']:+,.2f}. Since the signal close: ${sale['overnightNet']:+,.2f}."
                        )
                        lines.append(
                            f"[Opening receipt and P&L](https://chencharl.github.io/Trade_bo/?session={day}#lab-open)"
                        )
                    else:
                        lines.append("Model sale P&L is awaiting reconciliation.")
                messages[
                    f"{symbol} paper fill check · {opening['marketAt'][:10]} open"
                ] = "\n".join(lines)
        if targets is not None:
            previous = targets
        if opening:
            holdings = {k: opening["orders"][k]["heldShares"] for k in NAMES}
    return messages


def notify_changes(report, symbol):
    messages = notices(report, symbol)
    if not messages:
        return
    known = bot_issue_titles()
    for title, message in messages.items():
        if title not in known:
            gh(
                "api",
                "--method",
                "POST",
                f"repos/{REPO}/issues",
                "--input",
                "-",
                payload={
                    "title": title,
                    "body": message + f"\n\n[Open Strategy Lab]({LAB}) · "
                    f"[Public receipts](https://github.com/{REPO}/blob/forward-data/{LEDGERS[symbol]})",
                    "assignees": ["Chencharl"],
                },
            )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--symbol", choices=LEDGERS, required=True)
    symbol = parser.parse_args().symbol
    notify_changes(read_public(symbol), symbol)
