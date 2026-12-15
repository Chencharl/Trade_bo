"""Private, read-only Alpaca SIP check for the fixed five-session experiment."""

import argparse
import getpass
import hashlib
import http.client
import json
import math
import os
import re
import tempfile
import warnings
from datetime import datetime
from pathlib import Path
from urllib.parse import urlencode

from etf_forward_checks import LOCK
from etf_intraday import model_at_open
from etf_minute_forward import MINUTE, SYMBOLS, UTC, calendar
from etf_revisions import FINAL_LAG, compare
from etf_service import remote
from etf_session_health import PLAN
from etf_store import Journal, validate
from etf_stress import encoded
from spy_forward import iso
from spy_forward_ops import LEDGERS

VERSION = "etf-sip-check-1"
HOME = Path.home() / "Library/Application Support/TradeBo/minute-service/state"
LAG = 16 * MINUTE
stamp = datetime.fromisoformat


def private_write(path, body):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        f.write(body)
    Path(f.name).replace(path)


def checked_keys(key, secret):
    # Accept only paper credentials. Never interpolate user input in diagnostics.
    if not (
        re.fullmatch(r"PK[A-Za-z0-9]{10,64}", key)
        and re.fullmatch(r"[A-Za-z0-9_-]{20,128}", secret)
    ):
        raise ValueError("Invalid paper credentials")
    return key, secret


SERVICE = "com.tradebo.minute-sip"
ACCOUNT = "paper-market-data"


def keychain():
    # Never fall back to a plaintext or third-party keyring backend.
    from keyring.backends.macOS import Keyring

    return Keyring()


def credentials():
    if not (HOME / "sip.enabled").is_file():
        return None
    password = keychain().get_password(SERVICE, ACCOUNT)
    if not password:
        raise PermissionError("Paper access not configured")
    return checked_keys(*password.splitlines())


def download(start, through, keys):
    # Bars are labelled at the LEFT edge. The API bounds are inclusive.
    params = urlencode(
        dict(
            symbols="SPY,VTI",
            timeframe="1Min",
            feed="sip",
            adjustment="raw",
            start=iso(start),
            end=iso(through - MINUTE),
            sort="asc",
            limit=1000,
        )
    )
    conn = http.client.HTTPSConnection("data.alpaca.markets", timeout=12)
    try:
        conn.request(
            "GET",
            "/v2/stocks/bars?" + params,
            headers={"APCA-API-KEY-ID": keys[0], "APCA-API-SECRET-KEY": keys[1]},
        )
        response = conn.getresponse()
        # No redirects, pagination, error bodies, request URLs or headers in logs.
        if response.status == 200:
            raw = response.read(1024 * 1024)
            if len(raw) < 1024 * 1024:
                return raw
        if response.status in (401, 403):
            raise PermissionError("Check paper credentials and historical SIP access")
    except PermissionError:
        raise PermissionError(
            "Check paper credentials and historical SIP access"
        ) from None
    except (OSError, http.client.HTTPException, ValueError):
        pass
    finally:
        conn.close()
    raise RuntimeError("Historical SIP unavailable")


def parse(raw, start, through):
    payload = json.loads(raw)
    bars = payload["bars"]
    if (
        not isinstance(bars, dict)
        or not set(bars) <= set(SYMBOLS)
        or payload.get("next_page_token") is not None
    ):
        raise ValueError("Unexpected symbols or truncated session")
    output = {s: {} for s in SYMBOLS}
    for s, group in bars.items():
        last = start
        for bar in group:
            end = stamp(bar["t"]) + MINUTE
            price, volume = bar["c"], bar["v"]
            if (
                not last < end <= through
                or end.second
                or end.microsecond
                or type(price) not in (int, float)
                or not math.isfinite(price)
                or price <= 0
                or type(volume) not in (int, float)
                or not math.isfinite(volume)
                or volume < 0
            ):
                raise ValueError("Invalid SIP bar")
            last = end
            if volume > 0:
                output[s][iso(end)] = price
    return output


def review(book, ledgers, raw, through, retrieved):
    validate(book)
    day = book["day"]
    start, close = stamp(book["openAt"]), stamp(book["closeAt"])
    cal = calendar(start)
    if (
        day not in PLAN["dates"]
        or start != cal.session_open(day)
        or close != cal.session_close(day)
        or through.second
        or through.microsecond
        or not start < through <= close
        or through > stamp(book.get("sealedThrough") or book["through"])
        or retrieved < through + LAG
    ):
        raise ValueError("Invalid SIP comparison window")
    data = parse(raw, start, through)
    digest = hashlib.sha256(raw).hexdigest()
    funds = {}
    for s in SYMBOLS:
        basis = model_at_open(ledgers[s], s, day)
        funds[s] = compare(
            book["funds"][s], basis, start, through, data[s], retrieved, digest
        )
    return dict(
        version=VERSION,
        day=day,
        openAt=iso(start),
        through=iso(through),
        modelHash=LOCK["modelHash"],
        afterClose=through == close and retrieved >= close + FINAL_LAG,
        funds=funds,
    )


def store(db, report):
    db.execute("""CREATE TABLE IF NOT EXISTS sip_checks (
        day TEXT NOT NULL, retrieved TEXT NOT NULL, body BLOB NOT NULL,
        PRIMARY KEY(day,retrieved)) WITHOUT ROWID""")
    key = (report["day"], report["funds"]["SPY"]["retrieved"])
    body = encoded(report)
    with db:
        prior = db.execute(
            "SELECT body FROM sip_checks WHERE day=? AND retrieved=?", key
        ).fetchone()
        if prior and prior[0] != body:
            raise ValueError("Conflicting SIP observation")
        if not prior:
            db.execute("INSERT INTO sip_checks VALUES (?,?,?)", (*key, body))


def sync(
    root,
    journal,
    now,
    keys,
    fetch=remote,
    read=download,
    clock=lambda: datetime.now(UTC),
):
    # Read accepted checkpoints only. Never publish these data to forward-data.
    ledgers = None
    for day in PLAN["dates"]:
        book = journal.load(day, "published")
        if not book:
            continue
        start, end = map(stamp, (book["openAt"], book["closeAt"]))
        through = min(
            stamp(book.get("sealedThrough") or book.get("through") or book["openAt"]),
            now.replace(second=0, microsecond=0) - LAG,
            end,
        )
        if through <= start:
            continue
        path = root / "comparisons" / ("TradeBo-SIP-" + day + ".json")
        old = json.loads(path.read_bytes()) if path.exists() else None
        if old:
            if old["version"] != VERSION or old["day"] != day:
                raise ValueError("Unexpected private report")
            last = stamp(old["funds"]["SPY"]["retrieved"])
            if old["afterClose"] and all(
                len(f["rows"]) > 0 and all(r[2] is not None for r in f["rows"])
                for f in old["funds"].values()
            ):
                continue
            if through < stamp(old["through"]) or (
                now < last + (60 if old["afterClose"] else 15) * MINUTE
                and not (now >= end + FINAL_LAG and not old["afterClose"])
            ):
                continue
        if ledgers is None:
            ledgers = {s: json.loads(fetch(name)) for s, name in LEDGERS.items()}
        raw = read(start, through, keys)
        report = review(book, ledgers, raw, through, clock())
        store(journal.db, report)
        private_write(path, encoded(report))


def collect(root, journal, now):
    if not (keys := credentials()):
        return
    sync(root, journal, now, keys)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--setup",
        action="store_true",
        help="Verify then store Alpaca Paper credentials outside the repository",
    )
    args = parser.parse_args()
    os.umask(0o077)
    try:
        if args.setup:
            if not os.isatty(0):
                raise SystemExit("Run setup in a private terminal")
            # Do not let a terminal error switch getpass to visible input.
            warnings.simplefilter("error", getpass.GetPassWarning)
            pair = checked_keys(
                getpass.getpass("Paper key ID (hidden): "),
                getpass.getpass("Paper secret (hidden): "),
            )
            first = calendar(datetime.now(UTC)).session_open(PLAN["dates"][0])
            raw = download(first, first + 10 * MINUTE, pair)
            if not all(parse(raw, first, first + 10 * MINUTE).values()):
                raise SystemExit("Could not verify both funds")
            keychain().set_password(SERVICE, ACCOUNT, "\n".join(pair))
            private_write(HOME / "sip.enabled", b"1")
        if not (HOME / "sip.enabled").is_file():
            raise SystemExit(
                "No Alpaca Paper credentials. Run --setup in a private terminal."
            )
        db = Journal(HOME / "quotes.sqlite")
        try:
            collect(HOME, db, datetime.now(UTC))
        finally:
            db.close()
        print("Private review directory:", HOME / "comparisons")
    except PermissionError:
        raise SystemExit("Check local permissions and Alpaca Paper access.") from None
    except Exception:
        raise SystemExit(
            "SIP check unsuccessful. Verify credentials, connection and local archive."
        ) from None
