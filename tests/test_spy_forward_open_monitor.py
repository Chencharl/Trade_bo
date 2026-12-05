import copy
import sys
import unittest
from datetime import timedelta
from pathlib import Path

import numpy as np
from exchange_calendars import get_calendar

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from etf_open_monitor import build, scan
from etf_signal_alerts import notices
from spy_forward import PROTOCOLS, append_events, due, iso, locked_inputs, report


class RecordedOpenTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cal = get_calendar("XNYS", start="2026-11-01", end="2027-01-20")
        cls.books = {}
        for symbol, lock in PROTOCOLS.items():
            seed, model = locked_inputs(lock)
            events = []
            op = cl = lock["baseClose"]
            for d in cls.cal.sessions_in_range(lock["firstSignal"], "2026-12-08"):
                day = str(d.date())
                div = 0
                if day == "2026-12-07":
                    op = cl * (0.923456 if symbol == "SPY" else 0.928901)
                    cl = op * 0.99
                    div = 0.45
                if day == "2026-12-08":
                    op = cl * 1.03
                    cl = op
                    div = 0.35
                bars = {day: (day, op, cl, div, "2026-12-18" if div else "")}
                for phase, clock in [
                    ("open", cls.cal.session_open),
                    ("close", cls.cal.session_close),
                ]:
                    now = clock(day).to_pydatetime() + timedelta(minutes=24)
                    events = append_events(
                        cls.cal,
                        events,
                        due(cls.cal, events, now, lock),
                        bars,
                        {"quoteThrough": iso(now)},
                        now,
                        None,
                        seed,
                        model,
                        lock,
                    )
                    if day >= "2026-12-04":
                        cls.books[symbol, day, phase] = report(
                            cls.cal, events, lock=lock
                        )

    def test_full_cycle_uses_unrounded_fund_gap_and_net_account_sale(self):
        for s in PROTOCOLS:

            def snapshot(day, phase, prior=None):
                book = self.books[s, day, phase]
                return build(book, s, "a" * 40, prior, book["events"][-1]["recordedAt"])

            d = "2026-12-07"
            friday = snapshot("2026-12-04", "close")
            self.assertIsNone(friday["days"][d]["opening"])
            opened = snapshot(d, "open", friday)
            op = opened["days"][d]["opening"]
            self.assertAlmostEqual(op["gap"], -0.076544 if s == "SPY" else -0.071099)
            self.assertEqual(op["firstBelow"]["price"], op["price"])
            self.assertIsNone(opened["days"][d]["closing"])
            self.assertNotIn(
                f"{s} paper signal · {d} close", notices(self.books[s, d, "open"], s)
            )
            closed = snapshot(d, "close", opened)
            self.assertEqual(closed["days"][d]["opening"], op)
            c = closed["days"][d]["closing"]
            self.assertTrue(c["agrees"])
            self.assertAlmostEqual(c["actual"], c["modeled"], places=12)
            self.assertEqual(c["action"], "sell")
            self.assertIsNone(closed["days"][d]["sale"])
            self.assertNotIn(
                f"{s} paper fill check · 2026-12-08 open",
                notices(self.books[s, d, "close"], s),
            )
            filled = snapshot("2026-12-08", "open", closed)
            sale = filled["days"][d]["sale"]
            self.assertEqual(sale["entry"], "2026-12-04")
            q = 10000 / (PROTOCOLS[s]["baseClose"] * 1.0002 * 1.0001)
            self.assertAlmostEqual(q, sale["shares"])
            self.assertAlmostEqual(
                sale["positionNet"],
                q * (sale["openPrice"] * 0.9998 * 0.9999 + 0.45 + 0.35) - 10000,
                places=8,
            )
            self.assertAlmostEqual(
                sale["overnightNet"],
                q * (sale["fill"] + 0.35 - c["price"]) - sale["fee"],
                places=4,
            )
            self.assertEqual(filled["days"][d]["closing"], c)
            messages = notices(self.books[s, "2026-12-08", "open"], s)
            self.assertIn(
                "2026-12-07 16:00 EST", messages[f"{s} paper signal · {d} close"]
            )
            self.assertIn(
                f"{sale['positionNet']:+,.2f}",
                messages[f"{s} paper fill check · 2026-12-08 open"],
            )

    def test_cent_scan_handles_equality_and_disjoint_ranges(self):
        opened = 100.005

        def scores(changes):
            p = opened * (1 + changes)
            return np.where((p > 99.95) & (p < 99.985), 0.499, 0.5)

        scan1 = scan(opened, scores)
        self.assertEqual(scan1["firstBelow"]["price"], 99.98)
        self.assertEqual(scan1["firstBelow"]["precedingPrice"], 99.99)
        self.assertEqual(scan1["lowestPrice"], 80.01)
        self.assertIsNone(scan(opened, lambda x: np.full_like(x, 0.5))["firstBelow"])

    def test_future_changes_do_not_move_open_threshold_or_create_a_missed_signal(self):
        r = copy.deepcopy(self.books["VTI", "2026-12-07", "close"])
        now = r["events"][-1]["recordedAt"]
        opened = build(
            self.books["VTI", "2026-12-07", "open"], "VTI", "b" * 40, None, now
        )
        r["events"][-1]["level"] *= 0.93
        changed = build(r, "VTI", "b" * 40, None, now)
        self.assertEqual(
            opened["days"]["2026-12-07"]["opening"],
            changed["days"]["2026-12-07"]["opening"],
        )
        self.assertFalse(changed["days"]["2026-12-07"]["closing"]["agrees"])
        rewritten = copy.deepcopy(r)
        rewritten["events"][-2]["level"] *= 1.01
        with self.assertRaisesRegex(ValueError, "unchanged receipt prefix"):
            build(rewritten, "VTI", "b" * 40, opened, now)
        r["events"][-1].update(signal=None, recordedAt="2026-12-08T06:00:00+00:00")
        missed = build(r, "VTI", "b" * 40, opened, now)
        self.assertEqual(missed["days"]["2026-12-07"]["closing"]["action"], "missed")
        self.assertIsNone(missed["days"]["2026-12-07"]["closing"]["actual"])
        self.assertIsNone(missed["days"]["2026-12-07"]["sale"])
        self.assertNotIn("VTI paper signal · 2026-12-07 close", notices(r, "VTI"))
