"""US ETF swing research. Only closed bars can open a review. There is no order interface."""

import json
import math
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from functools import lru_cache
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

ET = ZoneInfo("America/New_York")
UTC = timezone.utc
VERSION = "etf-option-watch-1"
SYMBOLS = ("SPY", "VTI", "QQQ", "IWM", "SMH", "XLF", "XLV", "XLE", "TLT", "GLD")
FIVE = timedelta(minutes=5)
FRESH = timedelta(seconds=90)
CODES = (
    "study",
    "chain",
    "review",
    "chase",
    "stop",
    "target",
    "time",
    "expiry",
    "expired",
    "offline",
)


@lru_cache(maxsize=3)
def calendar(year):
    from exchange_calendars import get_calendar

    return get_calendar("XNYS", start=f"{year - 1}-01-01", end=f"{year + 1}-12-31")


def timing(now):
    cal = calendar(now.astimezone(ET).year)
    day = now.astimezone(ET).date().isoformat()
    s = cal.date_to_session(day, direction="next")
    if now >= cal.session_close(s).to_pydatetime() + timedelta(minutes=30):
        s = cal.next_session(s)
    start = cal.session_open(s).to_pydatetime()
    end = cal.session_close(s).to_pydatetime()
    previous = cal.previous_session(s)
    days = [str(d.date()) for d in cal.sessions_window(previous, -50)]
    horizon = [str(d.date()) for d in cal.sessions_window(s, 5)]
    phase = "upcoming" if now < start else "open" if now < end else "settling"
    due = (
        start + ((now - start) // FIVE) * FIVE
        if phase == "open" and now >= start + FIVE
        else None
    )
    return dict(
        day=str(s.date()),
        start=start,
        end=end,
        days=days,
        horizon=horizon,
        phase=phase,
        due=due,
    )


def chart(symbol, daily, host):
    if symbol not in SYMBOLS or host not in ("query1", "query2"):
        raise ValueError("instrument")
    q = "range=6mo&interval=1d&events=splits" if daily else "range=1d&interval=5m"
    url = f"https://{host}.finance.yahoo.com/v8/finance/chart/{symbol}?{q}&includePrePost=false"
    with urlopen(Request(url, headers={"User-Agent": "Mozilla/5.0"}), timeout=5) as r:
        return json.load(r)["chart"]["result"][0]


def rows(feed, symbol, interval):
    meta = feed["meta"]
    if [
        meta.get(k)
        for k in (
            "symbol",
            "currency",
            "instrumentType",
            "exchangeTimezoneName",
            "dataGranularity",
        )
    ] != [symbol, "USD", "ETF", "America/New_York", interval]:
        raise ValueError("wrong feed")
    stamps = feed["timestamp"]
    if stamps != sorted(set(stamps)):
        raise ValueError("unordered")
    q = feed["indicators"]["quote"][0]
    return list(
        zip(
            stamps,
            *(q[k] for k in ("open", "high", "low", "close", "volume")),
            strict=True,
        )
    )


def valid_bar(o, h, l, c, v):
    return (
        all(
            type(p) in (float, int) and math.isfinite(p) and p > 0
            for p in (o, h, l, c, v)
        )
        and l <= min(o, c) <= max(o, c) <= h
    )


def daily_rows(feed, symbol, days):
    if len(days) != 50:
        raise ValueError("calendar")
    last = calendar(int(days[-1][:4])).session_close(days[-1]).to_pydatetime()
    if datetime.fromtimestamp(feed["meta"]["regularMarketTime"], UTC) < last:
        raise ValueError("unfinished daily bar")
    for e in feed.get("events", {}).get("splits", {}).values():
        if datetime.fromtimestamp(e["date"], ET).date().isoformat() >= days[0]:
            raise ValueError("split")
    series = []
    for ts, o, h, l, c, v in rows(feed, symbol, "1d"):
        day = datetime.fromtimestamp(ts, ET).date().isoformat()
        if day in days:
            if not valid_bar(o, h, l, c, v):
                raise ValueError("invalid OHLC")
            series.append([day, o, h, l, c])
    if [r[0] for r in series] != days:
        raise ValueError("incomplete history")
    return series


def live_price(feed, symbol, clock, received):
    due = clock["due"]
    if (
        not due
        or not clock["start"] < due < clock["end"]
        or not due <= received < min(due + FRESH, clock["end"])
    ):
        raise ValueError("expired window")
    market = datetime.fromtimestamp(feed["meta"]["regularMarketTime"], UTC)
    if not due <= market <= received:
        raise ValueError("stale clock")
    for ts, o, h, l, c, v in rows(feed, symbol, "5m"):
        if ts == (due - FIVE).timestamp() and valid_bar(o, h, l, c, v):
            return dict(price=c, at=due.isoformat(), received=received.isoformat())
    raise ValueError("no completed bar")


def fetch(symbol, daily, clock, attempt):
    try:
        feed = chart(symbol, daily, "query1" if attempt % 2 == 0 else "query2")
        if daily:
            return daily_rows(feed, symbol, clock["days"])
        return live_price(feed, symbol, clock, datetime.now(UTC))
    except Exception:
        # No provider response, URLs, or request details leave the adapter.
        return None


def batch(symbols, daily, clock, attempt):
    with ThreadPoolExecutor(max_workers=4) as pool:
        jobs = {s: pool.submit(fetch, s, daily, clock, attempt) for s in symbols}
        return {s: v for s, j in jobs.items() if (v := j.result()) is not None}


def plan(series):
    if len(series) != 50:
        raise ValueError("history")
    closes = [r[4] for r in series]
    close = closes[-1]
    short = sum(closes[-20:]) / 20
    long = sum(closes) / 50
    atr = (
        sum(
            max(r[2] - r[3], abs(r[2] - prev[4]), abs(r[3] - prev[4]))
            for prev, r in zip(series[-15:-1], series[-14:], strict=True)
        )
        / 14
    )
    if not atr > 0:
        raise ValueError("zero range")
    sign = 1 if close > short > long else -1 if close < short < long else 0
    levels = {}
    for side, direction in (("call", 1), ("put", -1)):
        pivot = (
            max(r[2] for r in series[-5:])
            if direction == 1
            else min(r[3] for r in series[-5:])
        )
        trigger = round(round(pivot, 2) + direction * 0.01, 2)
        levels[side] = dict(
            trigger=trigger,
            limit=round(trigger + direction * 0.5 * atr, 2),
            stop=round(trigger - direction * atr, 2),
            target=round(trigger + direction * 2 * atr, 2),
        )
    return dict(
        close=close,
        change=(close / closes[-2] - 1) * 100,
        ma20=short,
        ma50=long,
        atr=atr,
        side="call" if sign == 1 else "put" if sign == -1 else None,
        levels=levels,
        series=series,
    )


def entry(p, price):
    if not p["side"]:
        return "neutral"
    if price is None:
        return "waiting"
    side = p["side"]
    level = p["levels"][side]
    direction = 1 if side == "call" else -1
    if direction * (price - level["limit"]) > 0:
        return "chase"
    if direction * (price - level["trigger"]) >= 0:
        return "review"
    return "watch"


def validate_watch(data, clock, now):
    if (
        set(data) != {"symbol", "side", "expiry", "strike", "stop", "target", "day"}
        or data["symbol"] not in SYMBOLS
        or data["side"] not in ("call", "put")
        or data["day"] != clock["day"]
    ):
        raise ValueError("plan")
    for k in ("strike", "stop", "target"):
        v = data[k]
        if (
            type(v) not in (int, float)
            or not math.isfinite(v)
            or not 0 < v < 1_000_000
            or round(v, 2) != v
        ):
            raise ValueError("price")
    if (data["target"] - data["stop"]) * (1 if data["side"] == "call" else -1) <= 0:
        raise ValueError("inverted stop")
    expiry = date.fromisoformat(data["expiry"])
    diff = (expiry - date.fromisoformat(clock["day"])).days
    if (
        not 0 <= diff <= 730
        or expiry.isoformat() != data["expiry"]
        or not calendar(expiry.year).is_session(data["expiry"])
    ):
        raise ValueError("expiry")
    return dict(**data, created=now.isoformat(), reviewDay=clock["horizon"][-1])


def review_deadline(day):
    return calendar(int(day[:4])).session_close(day).to_pydatetime() - timedelta(
        minutes=30
    )


def exit_review(w, clock, now, quote):
    today = now.astimezone(ET).date()
    expiry = date.fromisoformat(w["expiry"])
    if today > expiry or (
        today == expiry
        and now
        >= calendar(expiry.year).session_close(expiry.isoformat()).to_pydatetime()
    ):
        return "expired"
    if (expiry - today).days <= 14:
        return "expiry"
    deadline = review_deadline(w["reviewDay"])
    if now >= deadline:
        return "time"
    if (
        clock["phase"] != "open"
        or not quote
        or datetime.fromisoformat(quote["at"]) < datetime.fromisoformat(w["created"])
    ):
        return None
    return exit_level(w["side"], w, quote["price"])


def exit_level(side, levels, price):
    d = 1 if side == "call" else -1
    if d * (price - levels["stop"]) <= 0:
        return "stop"
    if d * (price - levels["target"]) >= 0:
        return "target"
    return None
