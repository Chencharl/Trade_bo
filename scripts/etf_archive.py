"""Sync immutable public receipts and paired rechecks to the private database."""

import argparse
import json
import os
from datetime import datetime
from pathlib import Path

from etf_minute_forward import UTC, NY, MINUTE, calendar
from etf_service import remote
from etf_sip import collect
from etf_tencent import collect as keyless
from etf_store import Journal
from etf_session_health import PLAN
from etf_revisions import VERSION, complete
from spy_forward_ops import request_worker


def archive(db, now, fetch=remote):
    cal = calendar(now)
    overdue = False
    for day in PLAN["dates"]:
        if now < cal.session_open(day):
            break
        closing = cal.session_close(day)
        prior = db.load(day, "published")
        if not prior or not prior["finished"] or now < closing + 60 * MINUTE:
            raw = fetch(f"minute-forward/{day}.json")
            if not raw:
                continue
            book = json.loads(raw)
            if book["day"] != day:
                raise ValueError("Different session")
            db.checkpoint(book, "published")
        done = db.db.execute(
            "SELECT count(*) FROM rereads WHERE day=? AND retrieved>=?",
            (day, (closing + 30 * MINUTE).isoformat()),
        ).fetchone()[0]
        if done >= 2 and now > closing + 24 * 60 * MINUTE:
            continue
        raw = fetch(f"revisions/{day}.json")
        report = json.loads(raw) if raw else None
        if report:
            if (report["version"], report["day"]) != (VERSION, day):
                raise ValueError("Different price review")
            db.reread(report)
        if closing + 31 * MINUTE <= now < closing + 120 * MINUTE and (
            not report or not complete(report)
        ):
            overdue = True
    if overdue:
        request_worker("etf-minute-audit.yml", now, cooldown=10)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    args = parser.parse_args()
    os.umask(0o077)
    now = datetime.now(UTC)
    local = now.astimezone(NY)
    if (
        PLAN["dates"][0] <= str(local.date()) <= PLAN["dates"][-1]
        and 9 <= local.hour <= 18
    ):
        journal = Journal(args.root / "quotes.sqlite")
        try:
            archive(journal, now)
            failed = []
            for name, task in (("Tencent", keyless), ("SIP", collect)):
                try:
                    task(args.root, journal, now)
                except Exception:
                    failed.append(name)
            if failed:
                raise SystemExit(
                    "Price check failed for "
                    + ", ".join(failed)
                    + ". Live records unchanged. Retry next archive cycle."
                )
        finally:
            journal.close()
