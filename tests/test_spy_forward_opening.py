import copy
import sys
import unittest
from datetime import date, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from spy_forward import LOCK, summarize
from spy_opening_check import check


class IndependentOpeningTest(unittest.TestCase):
    def test_signal_fills_costs_and_ex_dividend_opening(self):
        events = []
        d = date.fromisoformat(LOCK["firstSignal"])
        for i, price in enumerate([100, 110, 103, 104]):
            day = (d + timedelta(days=i)).isoformat()
            op = day + "T14:30:00+00:00"
            cl = day + "T21:00:00+00:00"
            div = 1 if i == 2 else 0
            events.append(
                dict(
                    date=day,
                    phase="open",
                    level=price,
                    marketAt=op,
                    recordedAt=op,
                    distribution=div,
                    payable="2026-12-02" if div else "",
                )
            )
            r = dict(protocol=LOCK, events=events, **summarize(events))
            self.assertIn(day, check(r))
            if i == 2:
                self.assertIn("sell", check(r))
                bad = copy.deepcopy(r)
                bad["fills"][-1]["commission"] += 0.1
                with self.assertRaises(ValueError):
                    check(bad)
            targets = dict(model=int(i != 1), trend=1, market=1)
            tomorrow = (d + timedelta(days=i + 1)).isoformat()
            events.append(
                dict(
                    date=day,
                    phase="close",
                    level=price + 0.5,
                    marketAt=cl,
                    recordedAt=cl,
                    nextOpenAt=tomorrow + "T14:30:00+00:00",
                    signal=dict(targets=targets),
                )
            )
            self.assertIn(
                "pending",
                check(dict(protocol=LOCK, events=events, **summarize(events))),
            )
