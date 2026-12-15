"""No-key same-day US minute cross-check. Keep provider readings on the Mac."""

import hashlib
import http.client
import json
import math
import os
import re
from datetime import datetime

from etf_intraday import model_at_open
from etf_minute_forward import MINUTE, NY, SYMBOLS, UTC, calendar
from etf_revisions import FINAL_LAG, LAG, compare
from etf_service import remote
from etf_session_health import PLAN
from etf_sip import HOME, private_write
from etf_store import Journal, validate
from etf_stress import encoded
from spy_forward import iso
from spy_forward_ops import LEDGERS

VERSION = "etf-tencent-check-1"
stamp = datetime.fromisoformat


def download(symbol):
    if symbol not in SYMBOLS:
        raise ValueError("Unexpected symbol")
    conn = http.client.HTTPSConnection("web.ifzq.gtimg.cn", timeout=12)
    try:
        conn.request(
            "GET",
            "/appstock/app/usMinute/query?code=us" + symbol,
            headers={
                "User-Agent": "TradeBo/1.0 (+https://github.com/Chencharl/Trade_bo)"
            },
        )
        res = conn.getresponse()
        if res.status == 200:
            raw = res.read(131072)
            if len(raw) < 131072:
                return raw
        raise RuntimeError("No minute response")
    finally:
        conn.close()


def parse(raw, symbol, day, opening, through):
    body = json.loads(raw)
    key = "us" + symbol
    bucket = body["data"][key]
    meta = bucket["qt"][key]
    series = bucket["data"]
    if (
        body["code"] != 0
        or meta[2] != symbol + ".AM"
        or meta[35] != "USD"
        or series["date"] != day.replace("-", "")
        or not meta[30].startswith(day + " ")
    ):
        raise ValueError("Different Tencent instrument or date")
    # The final row can already be labelled with the NEXT minute end.
    asof = stamp(meta[30]).replace(tzinfo=NY)
    result = {}
    prev = -1
    volume = None
    for line in series["data"]:
        match = re.fullmatch(
            r"([0-9]{2})([0-9]{2}) ([0-9]+(?:\.[0-9]+)?) ([0-9]+)", line
        )
        if not match:
            raise ValueError("Invalid minute record")
        hh, mm, price, cum = match.groups()
        slot = int(hh) * 60 + int(mm) - 570
        p = float(price)
        n = int(cum)
        if not (
            int(mm) < 60
            and prev < slot <= 390
            and math.isfinite(p)
            and p > 0
            and (volume is None or n >= volume)
        ):
            raise ValueError("Invalid or unordered minute")
        at = opening + slot * MINUTE
        # 09:30 is a baseline. Without adjacent volume readings we cannot
        # distinguish an actual trade from a repeated last price.
        if (
            slot > 0
            and at <= min(asof, through)
            and prev == slot - 1
            and volume is not None
            and n > volume
        ):
            result[iso(at)] = p
        prev, volume = slot, n
    if not result:
        raise ValueError("No completed minutes")
    return result


def collect(
    root, journal, now, fetch=remote, read=download, clock=lambda: datetime.now(UTC)
):
    day = now.astimezone(NY).date().isoformat()
    if day not in PLAN["dates"]:
        return
    book = journal.load(day, "published")
    if not book:
        return
    validate(book)
    start, end = map(stamp, (book["openAt"], book["closeAt"]))
    cal = calendar(now)
    if (
        book["day"] != day
        or start != cal.session_open(day)
        or end != cal.session_close(day)
    ):
        raise ValueError("Different session")
    upto = stamp(book.get("sealedThrough") or book.get("through") or book["openAt"])
    through = min(end, upto, now.replace(second=0, microsecond=0) - LAG)
    if through <= start:
        return
    final = through == end and now >= end + FINAL_LAG
    path = root / "comparisons" / ("TradeBo-Tencent-" + day + ".json")
    old = json.loads(path.read_bytes()) if path.is_file() else None
    if old:
        if old["day"] != day or old["version"] != VERSION:
            raise ValueError("Different source")
        last = max(stamp(f["retrieved"]) for f in old["funds"].values())
        if (
            through < stamp(old["through"])
            or (
                old["afterClose"]
                and all(
                    all(r[2] is not None for r in f["rows"])
                    for f in old["funds"].values()
                )
            )
            or (
                now < last + (60 if old["afterClose"] else 15) * MINUTE
                and not (final and not old["afterClose"])
            )
        ):
            return
    funds = {}
    for s in SYMBOLS:
        basis = model_at_open(json.loads(fetch(LEDGERS[s])), s, day)
        raw = read(s)
        received = clock()
        prices = parse(raw, s, day, start, through)
        funds[s] = compare(
            book["funds"][s],
            basis,
            start,
            through,
            prices,
            received,
            hashlib.sha256(raw).hexdigest(),
        )
    report = dict(
        day=day,
        version=VERSION,
        modelHash=book["modelHash"],
        openAt=iso(start),
        through=iso(through),
        afterClose=final,
        funds=funds,
    )
    body = encoded(report)
    db = journal.db
    with db:
        db.execute("""CREATE TABLE IF NOT EXISTS tencent_checks(
             day TEXT NOT NULL, retrieved TEXT NOT NULL, body BLOB NOT NULL,
             PRIMARY KEY(day,retrieved)) WITHOUT ROWID""")
        key = (day, funds["SPY"]["retrieved"])
        prior = db.execute(
            "SELECT body FROM tencent_checks WHERE day=? AND retrieved=?", key
        ).fetchone()
        if prior and prior[0] != body:
            raise ValueError("Conflicting Tencent history")
        if not prior:
            db.execute("INSERT INTO tencent_checks VALUES (?,?,?)", (*key, body))
    private_write(path, body)
    return report


if __name__ == "__main__":
    os.umask(0o077)
    db = Journal(HOME / "quotes.sqlite")
    try:
        check = collect(HOME, db, datetime.now(UTC))
        if check:
            print(
                check["day"],
                check["through"],
                {s: len(f["rows"]) for s, f in check["funds"].items()},
            )
    finally:
        db.close()
