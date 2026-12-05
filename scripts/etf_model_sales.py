"""After-cost P&L of completed model positions in the shared $10,000 ETF experiment."""

from math import isclose


def model_sales(report, days):
    scale = report["protocol"]["baseClose"] / 100
    dividends = {
        e["date"]: e["distribution"] * scale
        for e in report["events"]
        if e["phase"] == "open"
    }
    sales = {}
    entry, accumulated, previous = None, 0.0, None
    for day, fund in days.items():
        opening, close = fund["open"], fund["close"]
        if not opening:
            continue
        order = opening["orders"]["model"]
        if order["side"] == "buy":
            entry, accumulated = day, 0.0
        elif order["side"] == "sell":
            prior_close = previous["close"]
            qty = order["shares"]
            if not entry or not isclose(
                qty, previous["open"]["orders"]["model"]["heldShares"]
            ):
                raise ValueError("Sale does not match preceding position")
            signal = fund["signal"]
            if (
                not signal["targets"]
                or signal["targets"]["model"] != 0
                or signal["nextOpenAt"] != opening["marketAt"]
            ):
                raise ValueError("Sale does not match the closing signal")
            fee, slip = (report["protocol"][k] / 10000 for k in ("feeBp", "slipBp"))
            if not (
                order["heldShares"] == 0
                and isclose(order["fillPrice"], opening["price"] * (1 - slip))
                and isclose(
                    order["commission"], qty * order["fillPrice"] * fee, abs_tol=1e-8
                )
                and isclose(
                    order["slippage"], qty * opening["price"] * slip, abs_tol=1e-8
                )
            ):
                raise ValueError("Sale price or costs do not reconcile")
            # Prior holders own the ex-date entitlement even if they sell at the open.
            overnight = (
                qty * (opening["price"] + dividends[day] - prior_close["price"])
                - order["slippage"]
                - order["commission"]
            )
            sales[signal["marketAt"][:10]] = dict(
                day=day,
                entry=entry,
                marketAt=opening["marketAt"],
                recordedAt=opening["recordedAt"],
                openPrice=opening["price"],
                fill=order["fillPrice"],
                shares=qty,
                fee=order["commission"],
                slip=order["slippage"],
                overnightNet=overnight,
                sessionNet=prior_close["accounts"]["model"]["net"] + overnight,
                positionNet=accumulated + overnight,
            )
            entry = None
        if close and entry:
            accumulated += close["accounts"]["model"]["net"]
        previous = fund
    return sales
