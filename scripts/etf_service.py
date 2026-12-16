"""NYSE minute service. Durable first reads, batched public checkpoints, hot standby."""

import argparse
import base64
import copy
import json
import os
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from pathlib import Path

import etf_minute_forward as fw
import etf_bands as bands
from etf_minute_forward import MINUTE, NY, UTC, SYMBOLS
from etf_store import BATCH, Journal, validate
from etf_stress import encoded
from spy_forward import iso
from spy_forward_ops import REPO, gh, request_worker
from spy_forward_publish import git_blob

dt = datetime.fromisoformat


def remote(name):
    try:
        body = gh(
            "api",
            f"repos/{REPO}/contents/{name}?ref=forward-data",
            "--jq",
            ".content",
            timeout=8,
        )
    except subprocess.CalledProcessError as e:
        if "HTTP 404" in (e.stderr or ""):
            return None
        raise
    return base64.b64decode(body)


def publish(name, data, before, title, local=False):
    payload = dict(
        branch="forward-data", content=base64.b64encode(data).decode(), message=title
    )
    if before is not None:
        payload["sha"] = git_blob(before)
    if local:
        # Do not expose the machine's name, user, or configured git email.
        payload["author"] = payload["committer"] = dict(
            name="TradeBo collector", email="Chencharl@users.noreply.github.com"
        )
    gh(
        "api",
        "--method",
        "PUT",
        f"repos/{REPO}/contents/{name}",
        "--input",
        "-",
        "--silent",
        payload=payload,
        timeout=10,
    )


def checkpoint(public, direct, now, role, flush=False):
    """Freeze the published prefix. Local restarts cannot fill gaps with late downloads."""
    validate(public)
    validate(direct)
    if any(public[k] != direct[k] for k in ("day", "modelHash", "openAt", "closeAt")):
        raise ValueError("Cannot merge different sessions")
    start, end = dt(public["openAt"]), dt(public["closeAt"])
    sealed = dt(public.get("sealedThrough") or public["through"] or public["openAt"])
    if sealed >= end:
        return public
    result = copy.deepcopy(public)
    if "calibration" in direct and "calibration" not in public:
        result["calibration"] = direct["calibration"]
    same = result.get("calibration") == direct.get("calibration")
    limit = min(now.replace(second=0, microsecond=0), end)
    # A slot is irrevocable once closed in a checkpoint. The live receipt,
    # not the time of publication, must meet the <60 second requirement.
    for s, f in result["funds"].items():
        mine = direct["funds"][s]
        if mine["receipt"] and dt(mine["seen"]) <= now:
            if f["receipt"] and mine["receipt"] != f["receipt"]:
                raise ValueError("Different opening receipts")
            if not f["receipt"]:
                f.update(receipt=mine["receipt"], seen=mine["seen"])
        known = {p["at"] for k in ("priceOnly", "bars") for p in f.get(k, [])}
        for k in ("priceOnly", "bars"):
            for p in mine.get(k, []):
                if (
                    dt(p["observedAt"]) > now
                    or p["at"] in known
                    or not sealed < dt(p["at"]) <= limit
                ):
                    continue
                if k == "bars" and dt(p["at"]) < dt(f["seen"]):
                    continue
                f.setdefault(k, []).append(p)
                if same and k == "bars" and p["at"] in mine.get("ranges", {}):
                    f.setdefault("ranges", {})[p["at"]] = mine["ranges"][p["at"]]
        for k in ("priceOnly", "bars"):
            if k in f:
                f[k].sort(key=lambda p: p["at"])
    slots = [
        {dt(p["at"]) for k in ("priceOnly", "bars") for p in f.get(k, [])}
        for f in result["funds"].values()
    ]
    both = all(limit in points for points in slots)
    cutoff = limit if both or now >= limit + MINUTE else limit - MINUTE
    if cutoff <= sealed:
        return public
    if role == "primary" and not (flush or limit - sealed > 2 * BATCH * MINUTE):
        if any(
            (not f["receipt"] and limit > start + 21 * MINUTE)
            or any(
                f["receipt"] and max(sealed, dt(f["receipt"])) < dt(p["at"]) < end
                for p in f.get("priceOnly", [])
            )
            for f in result["funds"].values()
        ):
            return public
        # A just-awoken laptop may lack the beginning of a batch. Let the
        # always-on backup publish its complete observations in that case.
        if any(
            sealed + i * MINUTE not in points
            for points in slots
            for i in range(1, 1 + (cutoff - sealed) // MINUTE)
        ):
            return public
    # Never publish a partial pair beyond the sealed watermark.
    for f in result["funds"].values():
        for k in ("priceOnly", "bars"):
            if k in f:
                f[k] = [p for p in f[k] if dt(p["at"]) <= cutoff]
        if "ranges" in f:
            f["ranges"] = {at: v for at, v in f["ranges"].items() if dt(at) <= cutoff}
    # Keep a source history for the handover day. Already published ticks
    # predate this protocol and retain their original observation timestamps.
    prior = max(
        [sealed]
        + [
            dt(p["at"])
            for f in public["funds"].values()
            for k in ("bars", "priceOnly")
            for p in f.get(k, [])
        ]
    )
    if cutoff <= prior:
        return public
    result.setdefault("batches", []).append(
        dict(after=iso(prior), through=iso(cutoff), role=role, at=iso(now))
    )
    result.update(sealedThrough=iso(cutoff), publisher=role, batchMinutes=BATCH)
    fw.advance(result, cutoff + MINUTE)
    result["finished"] = cutoff >= end
    if cutoff < end:
        for f in result["funds"].values():
            f["episodes"] = fw.episodes(f["bars"], result["through"], False)
    previous = {key for key, _, _ in fw.pending(public)}
    urgent = any(key not in previous for key, _, _ in fw.pending(result))
    due = (cutoff - start) // MINUTE // BATCH > (sealed - start) // MINUTE // BATCH
    if not (flush or urgent or due):
        return public
    if (
        role == "backup"
        and now.second < 41
        and not (urgent or flush or now >= end + MINUTE)
    ):
        return public
    validate(result)
    return result


class Publisher:
    def __init__(self, root, role, db):
        self.root, self.role, self.db = root, role, db
        self.last = None

    def sync(self, book, now, flush=False):
        day = book["day"]
        name = f"minute-forward/{day}.json"
        raw = remote(name)
        if raw is None and self.role == "primary":
            # The local collector can register even if no runner starts.
            public = fw.initial(day, fw.calendar(now))
            public.update(batchMinutes=BATCH, sealedThrough=public["openAt"])
            raw = encoded(public)
            publish(name, raw, None, "Register ETF session " + day, True)
            request_worker("etf-minute-forward.yml", now, cooldown=3)
        if raw is None:
            raise ValueError("Missing registration")
        public = json.loads(raw)
        self.db.checkpoint(public, "published")
        if (
            self.role == "primary"
            and "sealedThrough" not in public
            and not public["finished"]
        ):
            # A pre-upgrade writer owns the session until it exits.
            # Never race that older executable, which lacks batch handover.
            for r in json.loads(
                gh(
                    "run",
                    "list",
                    "--repo",
                    REPO,
                    "--branch",
                    "main",
                    "--workflow",
                    "etf-minute-forward.yml",
                    "--limit",
                    "8",
                    "--json",
                    "status,headSha",
                    timeout=8,
                )
            ):
                if r["status"] == "in_progress":
                    try:
                        gh(
                            "api",
                            f"repos/{REPO}/contents/scripts/etf_service.py?ref={r['headSha']}",
                            "--silent",
                            timeout=8,
                        )
                    except subprocess.CalledProcessError:
                        return
        proposal = checkpoint(public, book, now, self.role, flush)
        if proposal is not public:
            before, raw = raw, encoded(proposal)
            # Compare-and-swap. A concurrent writer wins, then the next
            # tick adopts its immutable prefix and recomputes every episode.
            publish(
                name,
                raw,
                before,
                f"ETF {day} through {fw.eastern(proposal['sealedThrough'])} · {self.role}",
                self.role == "primary",
            )
            self.db.checkpoint(proposal, "published")
            print("Published", day, proposal["sealedThrough"], self.role, flush=True)
        if self.role == "backup":
            path = fw.layout(self.root, day)
            path.write_bytes(raw)
            fw.deliver(self.root, proposal)
            self.db.checkpoint(proposal, "published")
        elif self.role == "primary" and list(fw.pending(proposal)):
            request_worker("etf-minute-forward.yml", now, cooldown=2)
        self.last = proposal


def tick_due(now, book, role, last):
    if role == "shadow":
        return False
    end = dt(book["closeAt"])
    if now >= end + MINUTE:
        return True
    urgent = any(
        k not in (last or {}).get("notices", {}) for k, _, _ in fw.pending(book)
    )
    if urgent:
        return True
    if now.minute % BATCH == 0 and now.second >= (8 if role == "primary" else 41):
        if last and last.get("sealedThrough") == iso(
            now.replace(second=0, microsecond=0)
        ):
            return False
        return True
    # Check for primary-only notifications. This read never commits a tick.
    return role == "backup" and 24 <= now.second < 41


def ensure_backup(now):
    try:
        request_worker("etf-minute-forward.yml", now, cooldown=4)
    except (OSError, subprocess.SubprocessError, ValueError):
        print("Backup check deferred", flush=True)


def load_profile(root, role, opening):
    path = root / bands.FILE
    raw = (
        path.read_bytes() if role == "backup" and path.is_file() else remote(bands.FILE)
    )
    if raw:
        return bands.profile(json.loads(raw), opening)


def serve(root, role, db, now=None):
    now = now or datetime.now(UTC)
    local = now.astimezone(NY)
    if local.weekday() >= 5 or not 8 <= local.hour <= 16:
        return
    cal = fw.calendar(now)
    day = now.astimezone(NY).date().isoformat()
    if not cal.is_session(day):
        return
    start, end = (
        cal.session_open(day).to_pydatetime(),
        cal.session_close(day).to_pydatetime(),
    )
    if now < start - 60 * MINUTE or now >= end + MINUTE:
        return
    if role == "backup":
        fw.register_session(root)
    book = db.load(day) or fw.initial(day, cal)
    started = now
    stop = end + MINUTE
    if role == "backup" and now + 245 * MINUTE < end:
        stop = (now + 245 * MINUTE).replace(second=46, microsecond=0)
    bases = dict.fromkeys(SYMBOLS)
    publisher = Publisher(root, role, db)
    opening = start + 20 * MINUTE
    dispatch = sync = calibration = None
    check_at = now
    # The network clock and checkpoint publisher are independent. Slow
    # publication must not block the next minute's acquisition.
    with ThreadPoolExecutor(max_workers=4) as pool:
        if role == "primary":
            pool.submit(ensure_backup, now)
        while (now := datetime.now(UTC)) < stop:
            if day > bands.DATES[0] and "calibration" not in book and role != "shadow":
                if calibration and calibration.done():
                    try:
                        sample = calibration.result()
                        if sample:
                            book["calibration"] = sample
                    except Exception as exc:
                        print("Price band retry", type(exc).__name__, flush=True)
                    calibration = None
                if not calibration and now >= check_at and "calibration" not in book:
                    calibration = pool.submit(load_profile, root, role, book["openAt"])
                    check_at = now + bands.MINUTE
            if now >= start:
                if (
                    role != "shadow"
                    and now >= opening
                    and now < end
                    and any(not f["receipt"] for f in book["funds"].values())
                    and (not dispatch or dispatch.done())
                ):
                    dispatch = pool.submit(fw.request_open, now)
                    opening = now + 4 * MINUTE
                previous = {s: len(book["funds"][s]["bars"]) for s in SYMBOLS}
                tasks = {
                    s: pool.submit(
                        fw.capture, s, day, book["funds"][s], (start, end), bases[s]
                    )
                    for s in SYMBOLS
                }
                for s, task in tasks.items():
                    try:
                        bases[s] = task.result()
                        if len(book["funds"][s]["bars"]) > previous[s]:
                            bands.capture(book, s, bases[s])
                    except Exception as exc:
                        print(s, "retry", type(exc).__name__, flush=True)
                now = datetime.now(UTC)
                fw.advance(book, now)
                db.checkpoint(book)
                if sync and sync.done():
                    try:
                        sync.result()
                    except Exception as exc:
                        print("Checkpoint retry", type(exc).__name__, flush=True)
                    sync = None
                if not sync and tick_due(now, book, role, publisher.last):
                    sync = pool.submit(
                        sync_batch, root, role, copy.deepcopy(book), now, publisher
                    )
                if role == "backup":
                    fw.check_progress(book, now, started)
            now = datetime.now(UTC)
            wake = now.replace(second=0, microsecond=0) + timedelta(
                seconds=next((s for s in (8, 24, 41, 53) if s > now.second), 68)
            )
            if now < opening and any(not f["receipt"] for f in book["funds"].values()):
                wake = min(wake, opening)
            time.sleep(max(0, (min(wake, stop) - now).total_seconds()))
    now = datetime.now(UTC)
    fw.advance(book, now)
    db.checkpoint(book)
    if role != "shadow":
        publisher.sync(book, now, flush=True)
    if role == "backup":
        fw.check_progress(publisher.last, now, started, final=True)


def sync_batch(root, role, book, now, publisher):
    journal = Journal(root / "quotes.sqlite")
    try:
        worker = Publisher(root, role, journal)
        worker.sync(book, now)
        publisher.last = worker.last
    finally:
        journal.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument(
        "--role", choices=("primary", "backup", "shadow"), default="shadow"
    )
    args = parser.parse_args()
    os.umask(0o077)
    args.root.mkdir(mode=0o700, parents=True, exist_ok=True)
    database = Journal(args.root / "quotes.sqlite")
    try:
        serve(args.root, args.role, database)
    finally:
        database.close()
