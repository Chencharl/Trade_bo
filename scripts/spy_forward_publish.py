"""Publish only the verified ledger, using the previous Git blob as an atomic precondition."""

import argparse
import base64
import hashlib
import json
import os
import re
import time
from datetime import datetime, timezone
from pathlib import Path
from subprocess import CalledProcessError, SubprocessError
from spy_forward import guard, run
from spy_forward_ops import LEDGERS, REPO, gh


def source(receipt):
    if set(receipt) != {"prices", "issuer", "quoteThrough"} or not all(
        re.fullmatch("[0-9a-f]{64}", receipt[k]) for k in ("prices", "issuer")
    ):
        raise ValueError("Invalid public source receipt")
    datetime.fromisoformat(receipt["quoteThrough"])


def public_fields(report):
    for row in report["events"]:
        fields = {"date", "phase", "marketAt", "recordedAt", "run", "level", "source"}
        fields |= (
            {"distribution", "payable"}
            if row["phase"] == "open"
            else {"nextOpenAt", "signal"}
        )
        if set(row) != fields:
            raise ValueError("Unexpected fields in an event")
        if row.get("signal") is not None and set(row["signal"]) != {
            "probability",
            "features",
            "targets",
        }:
            raise ValueError("Unexpected fields in a signal")
        if (
            row["phase"] == "open"
            and row["payable"]
            and not re.fullmatch(r"\d{4}-\d{2}-\d{2}", row["payable"])
        ):
            raise ValueError("Invalid payable date")
    activation = report["activation"]
    if activation and (
        set(activation) != {"recordedAt", "marketSession", "source", "run"}
        or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", activation["marketSession"])
    ):
        raise ValueError("Unexpected activation receipt")
    for row in report["events"] + ([activation] if activation else []):
        datetime.fromisoformat(row["recordedAt"])
        if row["run"] is not None and not re.fullmatch("[0-9]+", row["run"]):
            raise ValueError("Invalid Actions run number")
        source(row["source"])


def git_blob(data):
    return hashlib.sha1(b"blob " + str(len(data)).encode() + b"\0" + data).hexdigest()


def publish(path, before, symbol="SPY"):
    data, old = path.read_bytes(), before.read_bytes()
    if data == old:
        print("No new receipts")
        return
    report, previous = json.loads(data), json.loads(old)
    run(path, verify_only=True, symbol=symbol)
    public_fields(report)
    publish_snapshot(
        LEDGERS[symbol],
        data,
        old,
        f"Record {symbol} forward observations for run " + os.environ["GITHUB_RUN_ID"],
        lambda: guard(previous, report, datetime.now(timezone.utc)),
    )


def publish_snapshot(filename, data, old, message, before_write=None):
    endpoint = f"repos/{REPO}/contents/{filename}"
    previous_sha = git_blob(old) if old is not None else None
    if os.getenv("TRADEBO_SPOOL") and not before_write:
        from etf_batch import stage

        return stage(Path(os.environ["TRADEBO_SPOOL"]), filename, data, previous_sha)
    payload = dict(
        branch="forward-data", content=base64.b64encode(data).decode(), message=message
    )
    if previous_sha:
        payload["sha"] = previous_sha
    for delay in (0, 12, 35):
        if delay:
            time.sleep(delay)
        try:
            try:
                actual = gh(
                    "api", endpoint + "?ref=forward-data", "--jq", ".sha"
                ).strip()
            except CalledProcessError as error:
                if previous_sha is not None or "HTTP 404" not in (error.stderr or ""):
                    raise
                actual = None
            if actual == git_blob(data):
                return
            if actual != previous_sha:
                raise ValueError(
                    "Another receipt was published; preserve the newer ledger"
                )
            if before_write:
                before_write()
            gh(
                "api",
                "--method",
                "PUT",
                endpoint,
                "--input",
                "-",
                "--silent",
                payload=payload,
            )
            return
        except (SubprocessError, OSError):
            pass
    raise RuntimeError("Publication failed after three attempts")


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("ledger", type=Path)
    p.add_argument("previous", type=Path)
    p.add_argument("--symbol", choices=LEDGERS, default="SPY")
    args = p.parse_args()
    try:
        publish(args.ledger, args.previous, args.symbol)
    except Exception as error:
        raise SystemExit("Publication failed (" + type(error).__name__ + ").") from None
