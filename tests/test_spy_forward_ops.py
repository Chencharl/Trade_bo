import copy
import json
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import spy_forward_ops as ops
import spy_forward_publish as pub

UTC = timezone.utc
DUE = datetime(2026, 12, 2, 21, 20, tzinfo=UTC)


def ledger():
    return {
        "nextObservation": DUE.isoformat(),
        "events": [
            {"date": "2026-12-01", "phase": "close", "signal": None},
            {"date": "2026-12-02", "phase": "open"},
        ],
    }


class ReceiptTest(unittest.TestCase):
    def test_independent_clock_retries_and_throttles(self):
        state = {}
        calls = []
        fire = lambda: calls.append(1)
        r = ledger()
        self.assertEqual(ops.watch(r, DUE, state, fire), "waiting")
        self.assertEqual(
            ops.watch(r, DUE + timedelta(minutes=3), state, fire), "dispatched"
        )
        self.assertEqual(
            ops.watch(r, DUE + timedelta(minutes=10), state, fire), "retry pending"
        )
        self.assertEqual(
            ops.watch(r, DUE + timedelta(minutes=18), state, fire), "dispatched"
        )
        r["nextObservation"] = (DUE + timedelta(hours=18)).isoformat()
        self.assertEqual(
            ops.watch(r, DUE + timedelta(minutes=30), state, fire), "waiting"
        )
        self.assertEqual(len(calls), 2)

    def test_alerts_before_deadline_and_after_a_miss(self):
        r = ledger()
        missed = ("2026-12-01", "close", "missed")
        overdue = ("2026-12-02", "close", "overdue")
        self.assertEqual(set(ops.incidents(r, DUE)), {missed})
        self.assertEqual(set(ops.incidents(r, DUE, failed=True)), {missed, overdue})
        self.assertEqual(
            set(ops.incidents(r, DUE + timedelta(minutes=30))), {missed, overdue}
        )

        def fake(*cmd, payload=None):
            if payload is None:
                return json.dumps(
                    [
                        {
                            "data": {
                                "repository": {
                                    "issues": {
                                        "nodes": [
                                            {
                                                "title": "SPY collection missed · 2026-12-01 close",
                                                "author": {
                                                    "login": "github-actions",
                                                    "__typename": "Bot",
                                                },
                                            }
                                        ]
                                    }
                                }
                            }
                        }
                    ]
                )
            self.assertEqual(
                payload["title"], "SPY collection overdue · 2026-12-02 close"
            )
            self.assertEqual(payload["assignees"], ["Chencharl"])

        with patch.object(ops, "gh", side_effect=fake) as github:
            ops.notify(r, DUE, failed=True)
            self.assertEqual(github.call_count, 2)

    def test_provider_retry_uses_the_original_ledger(self):
        with (
            patch("spy_forward.run", side_effect=[TimeoutError(), None]) as run,
            patch.object(ops.time, "sleep") as delay,
        ):
            ops.collect(Path("ledger.json"))
            self.assertEqual(run.call_count, 2)
            delay.assert_called_once_with(20)

    def test_public_schema_rejects_added_provider_fields(self):
        activation = dict(
            recordedAt=DUE.isoformat(),
            marketSession="2026-12-02",
            run="12",
            source=dict(prices="a" * 64, issuer="b" * 64, quoteThrough=DUE.isoformat()),
        )
        r = dict(events=[], activation=activation)
        pub.public_fields(r)
        bad = copy.deepcopy(r)
        bad["activation"]["source"]["headers"] = {"example": "fixture"}
        with self.assertRaises(ValueError):
            pub.public_fields(bad)

    @patch.dict("os.environ", GITHUB_RUN_ID="2")
    def test_retry_after_accepted_write_rechecks_remote_without_second_write(self):
        with tempfile.TemporaryDirectory() as d:
            before, new = Path(d) / "previous", Path(d) / "new"
            before.write_text("{}")
            new.write_text('{"events":[]}')
            with (
                patch.object(
                    pub,
                    "gh",
                    side_effect=[
                        pub.git_blob(before.read_bytes()),
                        subprocess.TimeoutExpired("gh", 45),
                        pub.git_blob(new.read_bytes()),
                    ],
                ) as gh,
                patch.object(pub, "run"),
                patch.object(pub, "guard"),
                patch.object(pub, "public_fields"),
                patch.object(pub.time, "sleep"),
            ):
                pub.publish(new, before)
                self.assertEqual(sum("PUT" in c.args for c in gh.call_args_list), 1)
            with (
                patch.object(pub, "gh", return_value="changed"),
                patch.object(pub, "run"),
                patch.object(pub, "public_fields"),
            ):
                with self.assertRaises(ValueError):
                    pub.publish(new, before)
