"""Record fresh minute closes and deliver the frozen paired forward warnings."""

import argparse
import json
import math
import os
import re
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
from exchange_calendars import get_calendar

from etf_intraday import fetch_chart, model_at_open, prices
from etf_signal_alerts import eastern
from etf_stress import encoded
from etf_forward_checks import LOCK, START
from spy_forward import PROTOCOLS, iso
from spy_forward_ops import NY, REPO, bot_issues, gh, read_public, request_worker
from spy_forward_publish import publish_snapshot

SYMBOLS = LOCK["symbols"]
MINUTE = timedelta(seconds=LOCK["barSeconds"])
UTC = timezone.utc


def initial(day, cal):
    return dict(
        version=LOCK["version"],
        modelHash=LOCK["modelHash"],
        day=day,
        openAt=iso(cal.session_open(day)),
        closeAt=iso(cal.session_close(day)),
        through=None,
        finished=False,
        funds={s: dict(receipt=None, seen=None, bars=[], episodes=[]) for s in SYMBOLS},
        notices={},
    )


def layout(directory, day):
    return directory / "minute-forward" / (day + ".json")


def episodes(bars, through, finished):
    result = []
    active = last = None
    for point in bars:
        at = datetime.fromisoformat(point["at"])
        if active is not None and at - last != MINUTE:
            active["end"] = "gap"
            active = None
        if point["score"] < LOCK["threshold"]:
            if active is None:
                active = dict(first=point, five=None, recovery=None, end="open")
                result.append(active)
            if (
                at - datetime.fromisoformat(active["first"]["at"])
                == LOCK["waitMinutes"][1] * MINUTE
            ):
                active["five"] = point
        elif active is not None:
            active.update(end="recovered", recovery=point)
            active = None
        last = at
    if active is not None:
        if through and datetime.fromisoformat(through) > last:
            active["end"] = "gap"
        elif finished:
            active["end"] = "bell"
    return result


def append_bar(fund, session, received, sample, score, digest):
    at, price = sample
    if not (
        fund["seen"]
        and max(
            datetime.fromisoformat(fund["seen"]),
            datetime.fromisoformat(fund["receipt"]),
        )
        <= at
        and session[0] < at <= received < session[1]
        and received - at < timedelta(seconds=LOCK["maxArrivalSecondsExclusive"])
        and at.second == 0
        and at.microsecond == 0
        and (not fund["bars"] or fund["bars"][-1]["at"] < iso(at))
    ):
        return
    if not (
        math.isfinite(price)
        and price > 0
        and 0 <= score <= 1
        and re.fullmatch("[0-9a-f]{64}", digest)
    ):
        raise ValueError("Invalid live observation")
    fund["bars"].append(
        dict(
            at=iso(at),
            price=price,
            score=score,
            observedAt=iso(received),
            digest=digest,
        )
    )


def live_bar(symbol, session, basis):
    chart, digest = fetch_chart(symbol)
    received = datetime.now(UTC)
    if received >= session[1] + MINUTE:
        return None
    # The 15:59–16:00 price is observable only after the bell. It cannot warn.
    quotes = prices(chart, symbol, (session[0], session[1] + MINUTE), received)
    minute = received.replace(second=0, microsecond=0)
    # Only accept the completed bar ending this minute, with reported trades.
    volumes = dict(
        zip(chart["timestamp"], chart["indicators"]["quote"][0]["volume"], strict=True)
    )
    volume = volumes.get(int((minute - MINUTE).timestamp()))
    for at, price, kind in reversed(quotes):
        if kind == "minute" and at == minute and volume and volume > 0:
            score = (
                float(basis[1](np.array([price]))[0])
                if basis and at < session[1]
                else None
            )
            return received, (at, price), score, digest
    return None


def capture(symbol, day, fund, session, basis):
    now = datetime.now(UTC)
    # The price clock must run even if the opening ledger is late or unreachable.
    if basis is None and session[0] + 20 * MINUTE <= now < session[1]:
        try:
            candidate = model_at_open(read_public(symbol, timeout=6), symbol, day)
            if candidate is not None:
                seen = datetime.now(UTC)
                if (
                    candidate[2] > seen
                    or LOCK["modelHash"] != PROTOCOLS[symbol]["modelHash"]
                ):
                    raise ValueError("Wrong opening receipt")
                if fund["receipt"] and iso(candidate[2]) != fund["receipt"]:
                    raise ValueError("Opening receipt changed")
                basis = candidate
                fund["receipt"] = iso(basis[2])
                if not fund["seen"]:
                    fund["seen"] = seen.isoformat(timespec="microseconds")
        except Exception as error:
            print(symbol, "opening unavailable:", type(error).__name__, flush=True)
    minute = datetime.now(UTC).replace(second=0, microsecond=0)
    only = fund.get("priceOnly", [])
    if (
        minute <= session[0]
        or minute > session[1]
        or any(rows and rows[-1]["at"] >= iso(minute) for rows in (only, fund["bars"]))
    ):
        return basis
    sample = live_bar(symbol, session, basis)
    if sample:
        received, (at, price), score, digest = sample
        if (
            score is not None
            and fund["seen"]
            and at >= datetime.fromisoformat(fund["seen"])
        ):
            append_bar(fund, session, *sample)
        elif (
            session[0] < at <= session[1]
            and at <= received < at + MINUTE
            and at.second == at.microsecond == 0
            and math.isfinite(price)
            and price > 0
            and re.fullmatch("[0-9a-f]{64}", digest)
        ):
            fund.setdefault("priceOnly", []).append(
                dict(at=iso(at), price=price, observedAt=iso(received), digest=digest)
            )
    return basis


def request_open(now):
    # Keep the dispatch out of the two market-data threads.
    try:
        request_worker("spy-forward.yml", now, cooldown=4)
    except Exception as error:
        print("Opening dispatch will retry:", type(error).__name__, flush=True)


def advance(book, now):
    start, end = (datetime.fromisoformat(book[k]) for k in ("openAt", "closeAt"))
    cutoff = min(end, now.replace(second=0, microsecond=0)) - MINUTE
    if cutoff > start:
        book["through"] = max(book["through"] or "", iso(cutoff))
    book["finished"] |= now >= end
    for f in book["funds"].values():
        f["episodes"] = episodes(f["bars"], book["through"], book["finished"])


def save(directory, book):
    path = layout(directory, book["day"])
    old = path.read_bytes() if path.exists() else None
    data = encoded(book)
    if data != old:
        publish_snapshot(
            str(path.relative_to(directory)),
            data,
            old,
            "Record paired minute warnings " + book["day"],
        )
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)


def pending(book):
    for s, f in book["funds"].items():
        for e in f["episodes"]:
            for rule, point in (("immediate", e["first"]), ("5 min", e["five"])):
                if not point:
                    continue
                first = e["first"]
                key = f"{s}|{rule}|{first['at']}"
                if key in book["notices"]:
                    continue
                change = point["price"] / first["price"] - 1
                title = f"TradeBo {s} {rule} · {eastern(first['at'])}"
                body = (
                    f"{s} provisional minute-close warning ({rule}). First low {eastern(first['at'])}, "
                    f"${first['price']:.4f}. Rule met {eastern(point['at'])}, ${point['price']:.4f} "
                    f"({change:+.3%}), score {point['score']:.4%}. Observed {eastern(point['observedAt'])}.\n\n"
                    f"The official close determines the next simulated order. "
                    f"[Session and receipts](https://chencharl.github.io/Trade_bo/?session={book['day']}#lab-open)"
                )
                yield key, title, body


def deliver(directory, book):
    queue = list(pending(book))
    if not queue:
        return
    known = {i["title"]: i["number"] for i in bot_issues(details=True)}
    endpoint = f"repos/{REPO}/issues"
    for key, title, body in queue:
        if title in known:
            response = gh("api", f"{endpoint}/{known[title]}")
        else:
            response = gh(
                "api",
                "--method",
                "POST",
                endpoint,
                "--input",
                "-",
                payload=dict(title=title, body=body, assignees=["Chencharl"]),
            )
        issue = json.loads(response)
        book["notices"][key] = dict(number=issue["number"], sentAt=issue["created_at"])
        save(directory, book)


def load(directory, day, cal):
    path = layout(directory, day)
    book = json.loads(path.read_bytes()) if path.exists() else initial(day, cal)
    if [book[k] for k in ("version", "day", "modelHash", "openAt", "closeAt")] != [
        LOCK["version"],
        day,
        LOCK["modelHash"],
        iso(cal.session_open(day)),
        iso(cal.session_close(day)),
    ]:
        raise ValueError("Unexpected minute warning ledger")
    return book


def index_sessions(directory):
    dates = sorted(
        p.stem for p in (directory / "minute-forward").glob("????-??-??.json")
    )
    filename = "minute-forward-index.json"
    path = directory / filename
    old = path.read_bytes() if path.exists() else None
    data = encoded(dict(version=LOCK["version"], dates=dates))
    if old != data:
        if old and not set(json.loads(old)["dates"]).issubset(dates):
            raise ValueError("Previously registered warning session disappeared")
        publish_snapshot(filename, data, old, "Register ETF minute warning sessions")
        path.write_bytes(data)


def calendar(now):
    return get_calendar(
        "XNYS",
        start=(
            min(now.date(), datetime.fromisoformat(START).date()) - timedelta(days=8)
        ).isoformat(),
        end=(
            max(now.date(), datetime.fromisoformat(START).date()) + timedelta(days=12)
        ).isoformat(),
    )


def trading_window(cal, now):
    day = now.astimezone(NY).date().isoformat()
    return (
        day >= START
        and cal.is_session(day)
        and cal.session_open(day) - 60 * MINUTE <= now < cal.session_close(day)
    )


def summarize(message):
    print(message, flush=True)
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as f:
            print(message, file=f)


def check_progress(book, now, started, *, final=False):
    start, end = (datetime.fromisoformat(book[k]) for k in ("openAt", "closeAt"))
    failures = []
    for symbol, fund in book["funds"].items():
        bars = fund["bars"]
        if final:
            summarize(
                f"{symbol} · {book['day']} · {len(bars)} timely closes · last ET {eastern(bars[-1]['at']) if bars else 'unavailable'}"
            )
        if not fund["seen"]:
            # Keep pricing when the opening receipt is late. Fail a stalled
            # price feed even during the scheduled 20-minute receipt delay.
            raw = fund.get("priceOnly", [])
            last = datetime.fromisoformat(raw[-1]["at"]) if raw else start
            if final or now - max(started, start, last) >= 4 * MINUTE:
                failures.append(
                    symbol + " opening receipt unavailable"
                    if final or now >= start + 30 * MINUTE
                    else symbol + " no fresh minute prices"
                )
            continue
        last = datetime.fromisoformat(bars[-1]["at"]) if bars else start
        since = max(started, datetime.fromisoformat(fund["seen"]), last)
        if now - since >= 4 * MINUTE or (
            final and (not bars or now - last >= 4 * MINUTE)
        ):
            failures.append(symbol + " no fresh minute closes")
    # A failure in one feed must not stop the other. The independent audit
    # raises a per-fund alert while this worker continues to retry.
    if failures and (final or len(failures) == len(book["funds"])):
        raise RuntimeError(", ".join(failures))


def run(directory, register=False):
    now = datetime.now(UTC)
    today = now.astimezone(NY).date().isoformat()
    cal = calendar(now)
    # Recover interrupted sessions and unsent notices, without inventing past observations.
    for date in cal.sessions_in_range(START, max(START, today)):
        day = str(date.date())
        if day >= today:
            break
        book = load(directory, day, cal)
        if not book["finished"]:
            advance(book, now)
            save(directory, book)
        if list(pending(book)):
            try:
                deliver(directory, book)
            except Exception as error:
                # The outbox stays on the data branch for the next scheduled run.
                print(
                    day, "warning delivery pending:", type(error).__name__, flush=True
                )
    day = str(cal.date_to_session(max(START, today), direction="next").date())
    book = load(directory, day, cal)
    start, end = (datetime.fromisoformat(book[k]) for k in ("openAt", "closeAt"))
    save(directory, book)
    index_sessions(directory)
    if register or day != today or now < start - 60 * MINUTE or now >= end + MINUTE:
        summarize(
            f"Registered {day}. Live collection did not run at {eastern(iso(now))}."
        )
        return
    started = now
    bases = dict.fromkeys(SYMBOLS)
    stop = min(end + MINUTE, now + 245 * MINUTE)
    if stop < end:
        stop = stop.replace(second=20, microsecond=0)
    next_open_attempt = start + 20 * MINUTE
    dispatch = None
    with ThreadPoolExecutor(max_workers=len(SYMBOLS) + 1) as pool:
        while (now := datetime.now(UTC)) < stop:
            if now >= start:
                if (
                    os.environ.get("TRADEBO_HOSTED_DISPATCH") == "1"
                    and next_open_attempt <= now < end
                    and any(not f["receipt"] for f in book["funds"].values())
                    and (dispatch is None or dispatch.done())
                ):
                    dispatch = pool.submit(request_open, now)
                    next_open_attempt = now + 4 * MINUTE
                jobs = {
                    s: pool.submit(
                        capture, s, day, book["funds"][s], (start, end), bases[s]
                    )
                    for s in SYMBOLS
                }
                for s, job in jobs.items():
                    try:
                        bases[s] = job.result()
                    except Exception as error:
                        print(
                            s, "minute unavailable:", type(error).__name__, flush=True
                        )
                advance(book, datetime.now(UTC))
                save(directory, book)
                try:
                    deliver(directory, book)
                except Exception as error:
                    print("Warning delivery pending:", type(error).__name__, flush=True)
                check_progress(book, datetime.now(UTC), started)
            now = datetime.now(UTC)
            # Poll on the clock; retry during the same minute if the bar was delayed.
            wake = now.replace(microsecond=0, second=0) + timedelta(
                seconds=next((s for s in (8, 24, 41, 53) if s > now.second), 68)
            )
            if now < next_open_attempt and any(
                not f["receipt"] for f in book["funds"].values()
            ):
                wake = min(wake, next_open_attempt)
            time.sleep(max(0, (min(wake, stop) - now).total_seconds()))
    advance(book, datetime.now(UTC))
    save(directory, book)
    deliver(directory, book)
    check_progress(book, datetime.now(UTC), started, final=True)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("directory", type=Path)
    p.add_argument("--register", action="store_true")
    p.add_argument("--gate", action="store_true")
    a = p.parse_args()
    if a.gate:
        now = datetime.now(UTC)
        active = trading_window(calendar(now), now)
        with open(os.environ["GITHUB_OUTPUT"], "a") as f:
            print("active=" + str(active).lower(), file=f)
        if not active:
            summarize(
                f"Outside the exchange collection window at {eastern(iso(now))}. Collection skipped."
            )
            print("::notice::Calendar check only. No minute collection was attempted.")
    else:
        run(a.directory, a.register)
