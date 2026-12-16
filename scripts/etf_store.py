"""Private SQLite journals. First reads and public receipts are distinct evidence."""

import json
import math
import re
import sqlite3
from datetime import datetime, timedelta

from etf_forward_checks import LOCK
from etf_stress import encoded

BATCH = 5
MINUTE = timedelta(minutes=1)
stamp = datetime.fromisoformat


def validate(book):
    start, end = map(stamp, (book["openAt"], book["closeAt"]))
    if (
        book["modelHash"] != LOCK["modelHash"]
        or book["version"] != LOCK["version"]
        or book["day"] != start.date().isoformat()
        or not start < end <= start + 390 * MINUTE
        or set(book["funds"]) != set(LOCK["symbols"])
    ):
        raise ValueError("Incorrect market session")
    cursor = start
    for batch in book.get("batches", []):
        after, through = stamp(batch["after"]), stamp(batch["through"])
        if not (
            cursor <= after < through <= end
            and stamp(batch["at"]) >= through
            and batch["role"] in ("primary", "backup")
        ):
            raise ValueError("Invalid batch provenance")
        cursor = through
    if book.get("batches") and cursor != stamp(book["sealedThrough"]):
        raise ValueError("Inconsistent checkpoint boundary")
    for symbol, fund in book["funds"].items():
        if fund.get("ranges"):
            from etf_bands import VERSION

            sample = book["calibration"]["funds"][symbol]
            scores = {p["at"]: p["score"] for p in fund["bars"]}
            if (
                book["calibration"]["version"] != VERSION
                or not sample["dates"]
                or max(sample["dates"]) >= book["day"]
                or any(
                    at not in scores or not 0 <= low <= scores[at] <= high <= 1
                    for at, (low, high) in fund["ranges"].items()
                )
            ):
                raise ValueError("Invalid price band")
        if bool(fund["receipt"]) != bool(fund["seen"]) or (
            fund["seen"]
            and not (
                start + 20 * MINUTE <= stamp(fund["receipt"]) <= stamp(fund["seen"])
            )
        ):
            raise ValueError("Invalid receipt")
        seen = set()
        for key in ("bars", "priceOnly"):
            prev = start
            for p in fund.get(key, []):
                at = stamp(p["at"])
                if not (
                    set(p)
                    == (
                        {"at", "price", "observedAt", "digest"}
                        | ({"score"} if key == "bars" else set())
                    )
                    and prev < at <= end
                    and at not in seen
                    and at.second == at.microsecond == 0
                    and at <= stamp(p["observedAt"]) < at + MINUTE
                    and math.isfinite(p["price"])
                    and p["price"] > 0
                    and re.fullmatch("[a-f0-9]{64}", p["digest"])
                ):
                    raise ValueError("Invalid, late or duplicate minute")
                if key == "bars":
                    if not (
                        fund["seen"]
                        and stamp(fund["seen"]) <= at < end
                        and 0 <= p["score"] <= 1
                    ):
                        raise ValueError("Ineligible score")
                elif "score" in p:
                    raise ValueError("Unexpected score on a price-only observation")
                prev = at
                seen.add(at)


class Journal:
    def __init__(self, path):
        self.db = sqlite3.connect(path, timeout=10)
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("PRAGMA synchronous=FULL")
        self.db.executescript("""
            CREATE TABLE IF NOT EXISTS ticks (
                stream TEXT NOT NULL CHECK(stream IN ('direct','published')),
                symbol TEXT NOT NULL CHECK(symbol IN ('SPY','VTI')),
                at TEXT NOT NULL, observed_at TEXT NOT NULL,
                price REAL NOT NULL CHECK(price>0), score REAL, digest TEXT NOT NULL,
                PRIMARY KEY(stream, symbol, at)
            ) WITHOUT ROWID;
            CREATE TABLE IF NOT EXISTS snapshots (
                day TEXT NOT NULL, stream TEXT NOT NULL, body BLOB NOT NULL,
                PRIMARY KEY(day, stream)
            ) WITHOUT ROWID;
            CREATE TABLE IF NOT EXISTS rereads (
                day TEXT NOT NULL, symbol TEXT NOT NULL, retrieved TEXT NOT NULL,
                digest TEXT NOT NULL, body BLOB NOT NULL,
                PRIMARY KEY(day, symbol, retrieved)
            ) WITHOUT ROWID;
        """)

    def checkpoint(self, book, stream="direct"):
        validate(book)
        previous = self.load(book["day"], stream)
        body = encoded(book)
        if previous == book:
            return
        if previous:
            if "calibration" in previous and previous["calibration"] != book.get(
                "calibration"
            ):
                raise ValueError("Changed band calibration")
            batches = previous.get("batches", [])
            if book.get("batches", [])[: len(batches)] != batches:
                raise ValueError("Source history changed")
            if any(book["notices"].get(k) != v for k, v in previous["notices"].items()):
                raise ValueError("Notification changed")
        with self.db:
            for symbol, fund in book["funds"].items():
                old = previous["funds"][symbol] if previous else {}
                if any(
                    fund.get("ranges", {}).get(k) != v
                    for k, v in old.get("ranges", {}).items()
                ):
                    raise ValueError("Changed score range")
                if old.get("receipt") and (old["receipt"], old["seen"]) != (
                    fund["receipt"],
                    fund["seen"],
                ):
                    raise ValueError("Receipt changed")
                for k in ("priceOnly", "bars"):
                    prefix = old.get(k, [])
                    rows = fund.get(k, [])
                    if rows[: len(prefix)] != prefix:
                        raise ValueError("Observation history changed")
                    self.db.executemany(
                        "INSERT INTO ticks VALUES (?,?,?,?,?,?,?)",
                        [
                            (
                                stream,
                                symbol,
                                p["at"],
                                p["observedAt"],
                                p["price"],
                                p.get("score"),
                                p["digest"],
                            )
                            for p in rows[len(prefix) :]
                        ],
                    )
            if previous and (
                (previous.get("through") or "") > (book.get("through") or "")
                or (previous["finished"] and not book["finished"])
            ):
                raise ValueError("Regressing snapshot")
            self.db.execute(
                "INSERT OR REPLACE INTO snapshots VALUES (?,?,?)",
                (book["day"], stream, body),
            )

    def load(self, day, stream="direct"):
        row = self.db.execute(
            "SELECT body FROM snapshots WHERE day=? AND stream=?", (day, stream)
        ).fetchone()
        return json.loads(row[0]) if row else None

    def reread(self, report):
        with self.db:
            for s, f in report["funds"].items():
                key = (report["day"], s, f["retrieved"])
                body = encoded(f)
                prior = self.db.execute(
                    "SELECT body FROM rereads WHERE day=? AND symbol=? AND retrieved=?",
                    key,
                ).fetchone()
                if prior:
                    if prior[0] != body:
                        raise ValueError("Conflicting revision")
                    continue
                self.db.execute(
                    "INSERT INTO rereads VALUES (?,?,?,?,?)", (*key, f["digest"], body)
                )

    def close(self):
        self.db.close()


def audit_limit(book, now):
    """Allow two minutes for ingestion plus one batch before reporting an outage."""
    if "sealedThrough" not in book:
        return now
    start, end = stamp(book["openAt"]), stamp(book["closeAt"])
    sealed = stamp(book["sealedThrough"])
    if (
        not start <= sealed <= end
        or sealed.second
        or sealed.microsecond
        or book["batchMinutes"] != BATCH
    ):
        raise ValueError("Unexpected checkpoint")
    if sealed == end or now >= end + (BATCH + 2) * MINUTE:
        return now
    return min(now, max(sealed + 2 * MINUTE, now - BATCH * MINUTE))
