import copy
import json
import sys
import tempfile
import unittest
from datetime import datetime, timezone, timedelta
from pathlib import Path
from unittest.mock import patch


sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import etf_batch as batch
import etf_minute_forward as fw
import etf_service as service
import etf_revisions as revisions
import etf_session_health as health
from etf_store import Journal, validate
from etf_stress import encoded
from spy_forward_publish import git_blob

DAY = "2026-12-15"
START = datetime(2026, 12, 15, 14, 30, tzinfo=timezone.utc)
M = fw.MINUTE
CAL = fw.calendar(START)
RECEIPT = START + 20 * M + timedelta(seconds=10)


def clock(i, seconds=8):
    return START + i * M + timedelta(seconds=seconds)


def stamp(i):
    return fw.iso(clock(i, 0))


def sample(n=26):
    b = fw.initial(DAY, CAL)
    for f in b["funds"].values():
        f.update(priceOnly=[])
        if n > 20:
            f.update(receipt=fw.iso(RECEIPT), seen=fw.iso(RECEIPT))
        for i in range(1, n + 1):
            p = dict(
                at=stamp(i), price=60.0, observedAt=fw.iso(clock(i)), digest="c" * 64
            )
            if i <= 20 or i == 390:
                f["priceOnly"].append(p)
            else:
                f["bars"].append(dict(p, score=0.6))
    fw.advance(b, clock(n))
    return b


class ServiceTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.path = self.root / "test.sqlite"

    def test_restart_append_only_and_cross_stream_conflict(self):
        first = sample()
        store = Journal(self.path)
        store.checkpoint(first)
        store.close()
        store = Journal(self.path)
        self.addCleanup(store.close)
        self.assertEqual(store.load(DAY), first)
        store.checkpoint(first)
        newer = sample(27)
        newer["funds"]["VTI"]["bars"][0]["price"] = 99.0
        with self.assertRaisesRegex(ValueError, "history changed"):
            store.checkpoint(newer)
        self.assertEqual(store.load(DAY), first)
        self.assertEqual(
            store.db.execute("select count(*) from ticks").fetchone()[0], 52
        )
        store.checkpoint(newer, "published")
        self.assertNotEqual(store.load(DAY), store.load(DAY, "published"))
        item = {
            "day": DAY,
            "funds": {"SPY": dict(retrieved=stamp(50), digest="a" * 64, rows=[])},
        }
        store.reread(item)
        store.reread(item)
        item["funds"]["SPY"]["rows"] = [[]]
        with self.assertRaises(ValueError):
            store.reread(item)

    def test_batch_reduces_publishes_with_preserved_timestamps(self):
        public = fw.initial(DAY, CAL)
        count = 0
        direct = sample(390)
        for i in range(1, 391):
            current = service.checkpoint(public, direct, clock(i), "primary")
            if current is not public:
                count += 1
            public = current
        self.assertEqual(count, 78)
        self.assertEqual(public["sealedThrough"], stamp(390))
        self.assertTrue(public["finished"])
        self.assertEqual(public["funds"], direct["funds"])
        self.assertIs(service.checkpoint(public, direct, clock(391), "backup"), public)

    def test_host_sleeps_standby_covers_and_primary_resumes_without_overwriting(self):
        direct = sample(30)
        b = service.checkpoint(fw.initial(DAY, CAL), direct, clock(20), "primary")
        b["funds"]["VTI"]["priceOnly"][0]["price"] = 123
        asleep = copy.deepcopy(direct)
        del asleep["funds"]["SPY"]["bars"][1]
        self.assertIs(service.checkpoint(b, asleep, clock(25), "primary"), b)
        self.assertIs(service.checkpoint(b, direct, clock(25, 24), "backup"), b)
        takeover = service.checkpoint(b, direct, clock(25, 41), "backup")
        self.assertEqual(takeover["publisher"], "backup")
        self.assertEqual(takeover["funds"]["VTI"]["priceOnly"][0]["price"], 123)
        again = service.checkpoint(takeover, asleep, clock(30), "primary")
        self.assertEqual(again["publisher"], "primary")
        self.assertEqual(again["funds"]["SPY"]["bars"], direct["funds"]["SPY"]["bars"])
        # A sealed gap is never filled by a later copy.
        missing = service.checkpoint(b, asleep, clock(25, 41), "backup")
        after = service.checkpoint(missing, direct, clock(30), "primary")
        self.assertNotIn(stamp(22), [p["at"] for p in after["funds"]["SPY"]["bars"]])

    def test_warning_bypasses_batch_and_does_not_wait_for_25(self):
        direct = sample(21)
        f = direct["funds"]["SPY"]
        f["bars"][0]["score"] = 0.49
        fw.advance(direct, clock(21))
        b = service.checkpoint(fw.initial(DAY, CAL), direct, clock(20), "primary")
        new = service.checkpoint(b, direct, clock(21), "primary")
        self.assertEqual(len(list(fw.pending(new))), 1)
        self.assertTrue(service.tick_due(clock(21), direct, "primary", b))
        self.assertFalse(service.tick_due(clock(21), direct, "shadow", b))
        self.assertEqual(new["sealedThrough"], stamp(21))

    def test_batch_clock_catches_stalls_without_spurious_gaps(self):
        b = service.checkpoint(fw.initial(DAY, CAL), sample(25), clock(25), "primary")
        reports = {
            s: dict(
                protocol=health.PROTOCOLS[s],
                events=[
                    dict(
                        phase="open",
                        date=DAY,
                        marketAt=stamp(0),
                        recordedAt=fw.iso(RECEIPT),
                    )
                ],
            )
            for s in fw.SYMBOLS
        }
        review = health.review(b, reports, clock(31))
        self.assertEqual(review["expected"], 25)
        self.assertEqual(review["funds"]["SPY"]["flags"], [])
        self.assertEqual(
            health.review(b, reports, clock(36))["funds"]["SPY"]["gap"]["minutes"], 4
        )
        self.assertTrue(health.review(b, reports, clock(397))["final"])

    def test_no_recovered_price_or_late_capture_can_be_live(self):
        for value in (stamp(22), stamp(20)):
            b = sample()
            b["funds"]["SPY"]["bars"][0]["observedAt"] = value
            with self.assertRaises(ValueError):
                validate(b)
        b = sample()
        b["funds"]["SPY"]["priceOnly"].append(b["funds"]["SPY"]["bars"][0])
        with self.assertRaises(ValueError):
            validate(b)

    def test_revisions_change_five_minute_confirmation_without_mutating_live(self):
        b = sample()
        for p in b["funds"]["SPY"]["bars"]:
            p.update(price=49.0, score=0.49)
        original = encoded(b)
        prices = {stamp(i): 49.0 for i in range(1, 27)}
        prices[stamp(22)] = 50.0
        f = b["funds"]["SPY"]

        def compare():
            return revisions.compare(
                f,
                (100, lambda x: x / 100, RECEIPT),
                START,
                clock(26, 0),
                prices,
                clock(45),
                "d" * 64,
            )

        report = compare()
        self.assertEqual(report["original"], [[21], [26]])
        self.assertEqual(report["revised"], [[21, 23], []])
        self.assertEqual(report["rows"][0][3:], [None, None])
        self.assertEqual(encoded(b), original)
        del prices[stamp(22)]
        report = compare()
        self.assertEqual(report["original"], report["revised"])
        self.assertEqual(report["revised"], [[21, 23], []])
        self.assertIsNone(report["rows"][21][4])
        f["bars"][0]["score"] = 0.6
        with self.assertRaisesRegex(ValueError, "reproduce"):
            compare()

    def test_aged_only_and_distinct_models(self):
        b = sample(390)
        models = {s: (100, lambda x: x / 100, RECEIPT) for s in fw.SYMBOLS}

        def fetch(s, start, end, require_volume):
            self.assertTrue(require_volume)
            return {stamp(i): 50 if s == "SPY" else 49 for i in range(1, 391)}, "b" * 64

        with patch.object(
            revisions, "model_at_open", side_effect=lambda c, s, d: models[s]
        ):
            for i, n in [(60, 45), (420, 390)]:
                r = revisions.report_for(b, models, clock(i), fetch, lambda: clock(i))
                self.assertEqual(len(r["funds"]["VTI"]["rows"]), n)
                self.assertEqual(r["afterClose"], i == 420)
                self.assertEqual(r["funds"]["SPY"]["revised"][0], [])
                self.assertEqual(r["funds"]["VTI"]["revised"][0], [21])
            self.assertEqual(r["funds"]["SPY"]["rows"][-1][3:], [None, None])

    def test_atomic_bundle_rejects_unrelated_paths_and_overwriting_race(self):
        name = "sampling/vti/2026-12-15.json"
        with self.assertRaises(ValueError):
            batch.stage(self.root, "../keys.json", b"{}", None)
        batch.stage(self.root, name, b'{"x":1}', git_blob(b"{}"))
        batch.stage(self.root, "session-health.json", b'{"v":1}', None)
        writes = []
        tree = {"truncated": False, "tree": [{"path": name, "sha": git_blob(b"{}")}]}

        def api(*args, **kwargs):
            if args[1] == "graphql":
                writes.append(kwargs["payload"]["variables"]["input"])
                return '{"data":{"createCommitOnBranch":{"commit":{}}}}'
            if "trees/" in args[1]:
                return json.dumps(tree)
            return "e" * 40

        batch.flush(self.root, "commit", api)
        self.assertEqual(len(writes), 1)
        self.assertEqual(len(writes[0]["fileChanges"]["additions"]), 2)
        tree["tree"][0]["sha"] = "a" * 40
        with self.assertRaises(ValueError):
            batch.flush(self.root, "commit", api)


if __name__ == "__main__":
    unittest.main()
