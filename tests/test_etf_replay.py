import copy
import hashlib
import json
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import etf_open_monitor
import etf_replay as replay
import test_spy_forward_open_monitor as fixture
from spy_forward_publish import git_blob

DAY = "2026-12-07"
START = DAY + "T14:30:00+00:00"
END = DAY + "T21:00:00+00:00"


def at(minute):
    return f"{DAY}T14:{minute:02}:00+00:00"


class RecoveryReplayTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        fixture.RecordedOpenTest.setUpClass()

    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)

    def setup_fund(self, s):
        ledger = fixture.RecordedOpenTest.books[s, DAY, "close"]
        monitor = etf_open_monitor.build(
            ledger,
            s,
            git_blob(replay.encoded(ledger)),
            None,
            ledger["events"][-1]["recordedAt"],
        )
        observed = monitor["days"][DAY]
        at_close = observed["closing"]["price"]
        self.audit = dict(
            version=replay.AUDIT_VERSION,
            symbol=s,
            day=DAY,
            openAt=START,
            closeAt=END,
            checkedThrough=END,
            polls={},
            recovered={
                at(m): dict(price=at_close, receivedAt=END, digest="d" * 64)
                for m in (32, 57)
            },
        )
        self.audit_path = self.root / f"sampling/{s.lower()}/{DAY}.json"
        self.audit_path.parent.mkdir(parents=True, exist_ok=True)
        self.audit_path.write_bytes(replay.encoded(self.audit))
        # Same market time, two distinct observed values, and an unscored quote.
        batch = dict(
            at=at(56),
            points=[
                [at(55), at_close, 0.50, "minute"],
                [at(55), at_close + 0.1, 0.51, "trade"],
                [at(56), at_close, None, "minute"],
            ],
        )
        book = dict(
            version=replay.TAPE_VERSION,
            symbol=s,
            modelHash=monitor["modelHash"],
            days={DAY: dict(openAt=START, closeAt=END, batches=[batch])},
        )
        return ledger, book, monitor

    def test_close_price_recovers_official_score_but_live_points_keep_their_recorded_values(
        self,
    ):
        for s in ("SPY", "VTI"):
            inputs = self.setup_fund(s)
            result = replay.build(self.root, s, DAY, *inputs)
            self.assertEqual(
                result["auditHash"],
                hashlib.sha256(self.audit_path.read_bytes()).hexdigest(),
            )
            self.assertEqual([p[2] for p in result["live"]], [0.50, 0.51])
            self.assertEqual([p[0] for p in result["replay"]], [at(32), at(57)])
            for p in result["replay"]:
                self.assertAlmostEqual(
                    p[2], inputs[0]["events"][-1]["signal"]["probability"], places=7
                )
            self.assertEqual(result["closing"]["action"], "sell")
            self.assertEqual(
                result["comparison"],
                dict(
                    replayBelow=2,
                    beforeOpeningBelow=1,
                    extraFirstAlert=1,
                    earlierCandidateAt=None,
                ),
            )
            # Move a later day's market levels and today's official close. Neither is a scoring input.
            future = copy.deepcopy(
                fixture.RecordedOpenTest.books[s, "2026-12-08", "close"]
            )
            for e in future["events"]:
                if e["date"] > DAY or (e["date"] == DAY and e["phase"] == "close"):
                    e["level"] *= 1.05
            pending = copy.deepcopy(inputs[2])
            pending["days"][DAY]["closing"] = None
            after = replay.build(self.root, s, DAY, future, inputs[1], pending)
            self.assertEqual(result["replay"], after["replay"])
            self.assertIsNone(after["closing"])

    def test_no_open_no_score_and_no_close_imputed_from_prices(self):
        _, book, monitor = self.setup_fund("SPY")
        ledger = fixture.RecordedOpenTest.books["SPY", "2026-12-04", "close"]
        book["days"].clear()
        monitor["days"].clear()
        r = replay.build(self.root, "SPY", DAY, ledger, book, monitor)
        self.assertEqual(len(r["replay"]), 2)
        self.assertTrue(all(p[2] is None for p in r["replay"]))
        self.assertEqual(r["live"], [])
        self.assertIsNone(r["closing"])
        self.assertIsNone(r["comparison"]["extraFirstAlert"])

    def test_first_alert_counts_once_per_fund_and_equality_does_not_cross(self):
        def point(m, score):
            return (at(m), 100, score, END)

        points = [
            point(m, v) for m, v in [(32, 0.4), (37, 0.50), (42, 0.49), (47, 0.48)]
        ]
        opening = replay.stamp(at(35))
        compare = replay.alert_comparison
        self.assertEqual(compare([], points[:2], opening)["extraFirstAlert"], 0)
        self.assertEqual(compare([], points, opening)["extraFirstAlert"], 1)
        actual = compare([point(45, 0.49)], points, opening)
        self.assertEqual(
            actual,
            dict(
                replayBelow=3,
                beforeOpeningBelow=1,
                extraFirstAlert=0,
                earlierCandidateAt=at(42),
            ),
        )
        self.assertIsNone(
            compare([point(41, 0.49)], points, opening)["earlierCandidateAt"]
        )

    def test_reject_unmatched_close_and_unverified_recovery(self):
        ledger, book, monitor = self.setup_fund("SPY")
        bad = copy.deepcopy(monitor)
        bad["days"][DAY]["closing"]["action"] = "hold"
        with self.assertRaisesRegex(ValueError, "Different closing decision"):
            replay.build(self.root, "SPY", DAY, ledger, book, bad)
        for edit in ("digest", "fresh", "future"):
            audit = copy.deepcopy(self.audit)
            if edit == "digest":
                audit["recovered"][at(32)]["digest"] = ""
            elif edit == "fresh":
                audit["polls"][at(32)] = [dict(fresh=True)]
            else:
                audit["checkedThrough"] = at(58)
            self.audit_path.write_bytes(replay.encoded(audit))
            with self.assertRaisesRegex(ValueError, "missed window"):
                replay.build(self.root, "SPY", DAY, ledger, book, monitor)

    def test_publication_only_writes_derived_receipt_and_repeat_is_idempotent(self):
        ledger, book, monitor = self.setup_fund("SPY")
        archives = {
            "ledger.json": ledger,
            "intraday-spy.json": book,
            "open-spy.json": monitor,
        }
        for name, value in archives.items():
            (self.root / name).write_bytes(replay.encoded(value))

        def publish(name, data, old, message):
            self.assertEqual(name, f"replay/spy/{DAY}.json")
            self.assertIsNone(old)
            path = self.root / name
            path.parent.mkdir(parents=True)
            path.write_bytes(data)

        with patch.object(replay, "publish_snapshot", side_effect=publish) as write:
            one = replay.run(self.root, "SPY", [DAY], True)
            self.assertEqual(one, replay.run(self.root, "SPY", [DAY], True))
            write.assert_called_once()
            monitor["days"][DAY]["closing"] = None
            (self.root / "open-spy.json").write_bytes(replay.encoded(monitor))
            with self.assertRaisesRegex(ValueError, "regressed"):
                replay.run(self.root, "SPY", [DAY], True)
        self.assertEqual(json.loads((self.root / "ledger.json").read_bytes()), ledger)
        self.assertEqual(
            json.loads((self.root / "intraday-spy.json").read_bytes()), book
        )
