"""Personal Yahoo chain reader and reproducible long-option comparison. No order API."""

import logging
import math
from datetime import date, datetime, timedelta
from statistics import median

import option_plans as op

VERSION = "etf-option-chain-1"
# This is an independent read-only study. The ETF signal and exit rules are unchanged.
LIFETIME = timedelta(seconds=90)


def sensitivity(spot, strike, years, iv, side):
    """European sensitivity proxy with r=q=0. Per underlying unit, per calendar day."""
    root = math.sqrt(years)
    d1 = math.log(spot / strike) / (iv * root) + iv * root / 2
    delta = 0.5 * math.erfc(-d1 / math.sqrt(2)) - int(side == "put")
    theta = (
        -spot
        * math.exp(-0.5 * d1 * d1)
        * iv
        / (2 * math.sqrt(2 * math.pi) * root * 365)
    )
    return delta, theta


def number(v):
    if isinstance(v, bool):
        return None
    try:
        value = float(v)
        if math.isfinite(value):
            return value
    except (TypeError, ValueError, OverflowError):
        pass
    return None


def count(v):
    n = number(v)
    return int(n) if n is not None and n >= 0 and n.is_integer() else None


def parse(raw, symbol, side, expiry, spot, origin, received, active, *, near=True):
    k = number(raw.get("strike"))
    if (
        not k
        or not 0 < k < 100000
        or round(k, 2) != k
        or (near and abs(k / spot - 1) > 0.05000000001)
    ):
        return None
    occ = f"{symbol}{expiry:%y%m%d}{side[0].upper()}{round(k * 1000):08d}"
    if (
        raw.get("contractSymbol") != occ
        or raw.get("contractSize") != "REGULAR"
        or raw.get("currency") != "USD"
    ):
        return None
    bid, ask, iv = [number(raw.get(key)) for key in ("bid", "ask", "impliedVolatility")]
    intrinsic = max(0, (spot - k) * (1 if side == "call" else -1))
    if not (
        bid
        and ask
        and 0 < bid <= ask <= max(k, spot)
        and ask + 0.01 >= intrinsic
        and iv
        and 0.01 <= iv <= 5
    ):
        return None
    volume, oi = count(raw.get("volume")), count(raw.get("openInterest"))
    trade = raw.get("lastTradeDate")
    if not isinstance(trade, datetime) or not trade.tzinfo:
        trade = None
    if trade is not None and trade > received:
        return None
    close = op.calendar(expiry.year).session_close(expiry.isoformat()).to_pydatetime()
    years = (close - origin).total_seconds() / (86400 * 365)
    if years <= 0:
        return None
    delta, theta = sensitivity(spot, k, years, iv, side)
    mid = (bid + ask) / 2
    spread = (ask - bid) / mid
    decay = -theta / mid
    issues = []
    if spread > 0.10 + 1e-10:
        issues.append("spread")
    if volume is None or volume < 10:
        issues.append("volume")
    if oi is None or oi < 100:
        issues.append("oi")
    if not 0.40 <= abs(delta) <= 0.65:
        issues.append("delta")
    if decay > 0.03:
        issues.append("theta")
    if (
        not trade
        or trade.astimezone(op.ET).date() != origin.astimezone(op.ET).date()
        or (active and received - trade > timedelta(minutes=20))
    ):
        issues.append("trade")
    return {
        "occ": occ,
        "expiry": expiry.isoformat(),
        "strike": k,
        "bid": bid,
        "ask": ask,
        "iv": iv,
        "spread": spread,
        "decay": decay,
        "volume": volume,
        "oi": oi,
        "lastTrade": trade.isoformat() if trade else None,
        "delta": delta,
        "theta": theta,
        "issues": issues,
        "spot": spot,
        "spotAt": origin.isoformat(),
    }


def evaluate(symbol, side, day, expiry, origin, spot, records, received, active):
    rows = []
    contracts = set()
    for raw in records:
        item = parse(raw, symbol, side, expiry, spot, origin, received, active)
        if not item:
            continue
        if item["occ"] in contracts:
            raise ValueError("duplicate contract")
        contracts.add(item["occ"])
        rows.append(item)
    ref = median(x["iv"] for x in rows) if len(rows) >= 3 else None
    for x in rows:
        x["dte"] = (expiry - day).days
        x["ivMedian"] = ref
        if ref is None:
            x["issues"].append("thin")
        elif x["iv"] > 1.25 * ref:
            x["issues"].append("iv")
    return rows


def ordering(x):
    # Prefer a near-0.50 delta bucket, then tighter markets and lower time cost.
    return (
        len(x["issues"]) != 0,
        not 0.45 <= abs(x["delta"]) <= 0.55,
        x["spread"],
        x["decay"],
        abs(abs(x["delta"]) - 0.50),
        -(x["oi"] or 0),
        x["occ"],
    )


def ticker(symbol):
    import yfinance as yf

    logging.getLogger("yfinance").setLevel(logging.CRITICAL)
    return yf.Ticker(symbol)


def archive_row(raw):
    # Only market fields, never headers, cookies, raw response text or dataframe metadata.
    row = {
        k: number(raw.get(k))
        for k in (
            "strike",
            "bid",
            "ask",
            "lastPrice",
            "impliedVolatility",
            "volume",
            "openInterest",
        )
    }
    for k in ("contractSymbol", "currency", "contractSize"):
        val = raw.get(k)
        row[k] = (
            val if isinstance(val, str) and len(val) <= 40 and val.isalnum() else None
        )
    trade = raw.get("lastTradeDate")
    row["lastTradeDate"] = (
        trade.isoformat() if isinstance(trade, datetime) and trade.tzinfo else None
    )
    return row


def scan(
    symbol,
    side,
    session,
    bar=None,
    *,
    provider=ticker,
    clock=lambda: datetime.now(op.UTC),
):
    """Pull every expiry in the window. An incomplete request cannot win the comparison."""
    if symbol not in op.SYMBOLS or side not in ("call", "put"):
        raise ValueError("invalid instrument")
    start = clock()
    day = date.fromisoformat(session["day"])
    active = bar is not None
    result = {
        "version": VERSION,
        "symbol": symbol,
        "side": side,
        "day": day.isoformat(),
        "started": start.isoformat(),
        "barAt": bar and bar["at"],
        "mode": "trigger" if active else "preview",
        "expiries": [],
        "spots": [],
        "count": 0,
        "eligible": 0,
        "checked": 0,
        "rows": [],
        "reason": None,
    }
    if active:
        result["_chain"] = []

    def finish(reason, rows=None):
        result["reason"] = reason
        result["readAt"] = clock().isoformat()
        if rows:
            use = sorted(rows, key=ordering)
            result["eligible"] = sum(not v["issues"] for v in use)
            result["checked"] = len(use)
            if result["eligible"] == 0:
                # Show the tightest rejected market at each expiry, never as a pick.
                use = sorted(use, key=lambda v: (v["spread"], abs(v["delta"])))
                by_date = {}
                for v in use:
                    by_date.setdefault(v["expiry"], v)
                use = list(by_date.values())
            else:
                use = [v for v in use if not v["issues"]]
            result["rows"] = use[:3]
        return result

    if active:
        mark = datetime.fromisoformat(bar["at"])
        receipt = datetime.fromisoformat(bar["received"])
        if (
            session["phase"] != "open"
            or mark != session["due"]
            or not mark <= receipt < mark + op.FRESH
            or not receipt <= start < mark + op.FIVE
        ):
            return finish("stale")
    elif session["phase"] != "upcoming":
        return finish("closed")
    try:
        t = provider(symbol)
        dates = sorted({date.fromisoformat(e) for e in t.options})
        if not dates:
            return finish("unavailable")
        dates = [e for e in dates if 30 <= (e - day).days <= 60]
        if not dates:
            return finish("noExpiry")
        output = []
        for expiry in dates:
            at = clock()
            if at >= start + LIFETIME or (active and at >= mark + op.FIVE):
                return finish("stale")
            if not op.calendar(expiry.year).is_session(expiry.isoformat()):
                return finish("incomplete")
            chain = t.option_chain(expiry.isoformat())
            received = clock()
            meta = chain.underlying
            if (
                meta.get("symbol") != symbol
                or meta.get("currency") != "USD"
                or meta.get("quoteType") != "ETF"
            ):
                return finish("instrument")
            spot = number(meta.get("regularMarketPrice"))
            origin = datetime.fromtimestamp(meta["regularMarketTime"], op.UTC)
            if not spot or spot <= 0 or origin > received:
                return finish("stale")
            if active:
                if (
                    origin < mark
                    or received - origin > LIFETIME
                    or received >= min(mark + op.FIVE, session["end"])
                    or abs(spot / bar["price"] - 1) > 0.005
                ):
                    return finish("stale")
            else:
                last = session["days"][-1]
                if (
                    origin
                    != op.calendar(int(last[:4])).session_close(last).to_pydatetime()
                ):
                    return finish("stale")
            table = chain.puts if side == "put" else chain.calls
            records = table.to_dict("records")
            if active:
                # Retain the full, unscreened strike list for the direction under study.
                result["_chain"].append(
                    {
                        "expiry": expiry.isoformat(),
                        "readAt": received.isoformat(),
                        "spot": spot,
                        "spotAt": origin.isoformat(),
                        "rows": [archive_row(r) for r in records],
                    }
                )
            prefix = f"{symbol}{expiry:%y%m%d}{side[0].upper()}"
            if not any(
                str(r.get("contractSymbol")).startswith(prefix) for r in records
            ):
                return finish("incomplete")
            group = evaluate(
                symbol, side, day, expiry, origin, spot, records, received, active
            )
            output.extend(group)
            result["count"] += len(records)
            result["expiries"].append(expiry.isoformat())
            result["spots"].append({"price": spot, "at": origin.isoformat()})
        if clock() - start >= LIFETIME or any(
            active and clock() - datetime.fromisoformat(x["at"]) >= LIFETIME
            for x in result["spots"]
        ):
            return finish("stale")
        return finish(
            None if any(not v["issues"] for v in output) else "filtered", output
        )
    except Exception:  # noqa: BLE001
        # Library errors can contain URLs and cookies. Only expose a bounded reason.
        return finish("incomplete" if result["expiries"] else "unavailable")


def usable(report, now, c, side, bar):
    if not report or report["day"] != c["day"] or report["side"] != side:
        return False
    if not bar:
        return report["mode"] == "preview" and c["phase"] == "upcoming"
    return (
        report["mode"] == "trigger"
        and report["barAt"] == bar["at"]
        and c["phase"] == "open"
        and c["due"] is not None
        and c["due"].isoformat() == bar["at"]
        and datetime.fromisoformat(bar["received"])
        <= datetime.fromisoformat(report["started"])
        <= datetime.fromisoformat(report["readAt"])
        and datetime.fromisoformat(report["readAt"])
        <= now
        < datetime.fromisoformat(report["started"]) + LIFETIME
        and all(
            now - datetime.fromisoformat(v["at"]) < timedelta(seconds=150)
            for v in report["spots"]
            if report["reason"] in (None, "filtered")
        )
    )
