import json
import math
import sys
import unittest
from datetime import datetime, timedelta
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
from etf_price_stress import (
    DAY,
    FIRST,
    PROTOCOLS,
    STUDY,
    TICKS,
    calibration,
    locked_inputs,
    pack_grid,
    scenarios,
    score_path,
)
from spy_study import observations
from verify_etf_minute_wait_study import scalar


class PriceStressTests(unittest.TestCase):
    def test_three_readings_align_and_missing_close_stays_unknown(self):
        start = datetime.fromisoformat(DAY + "T14:30:00+00:00")
        meta = dict(
            day=DAY, openAt=start.isoformat(), modelHash=PROTOCOLS["SPY"]["modelHash"]
        )
        end = DAY + "T21:00:00+00:00"
        bars = [
            dict(at=(start + timedelta(minutes=i)).isoformat(), price=500.0, score=0.5)
            for i in range(FIRST, 390)
        ]
        book = dict(
            **meta,
            finished=True,
            closeAt=end,
            funds={"SPY": dict(priceOnly=[], bars=bars)},
        )

        def comparison(version, delta):
            rows = [[i, 500.0, 500.0 + delta, 0.5, 0.51] for i in range(FIRST, 390)]
            return dict(
                **meta,
                afterClose=True,
                through=end,
                version=version,
                funds={"SPY": dict(rows=rows)},
            )

        y = comparison("etf-revisions-1", -0.04)
        t = comparison("etf-tencent-check-1", 0.02)
        t["funds"]["SPY"]["rows"][-1][2] = 501.0
        paths, stats = calibration(book, y, t, "SPY")
        self.assertAlmostEqual(stats["t"]["p95"], 2.0)
        self.assertEqual(stats["t"]["max"], 100.0)
        shifts = scenarios(paths, stats, 189)
        self.assertAlmostEqual(shifts["y"][0], -0.04)
        self.assertAlmostEqual(shifts["t"][-2], 0.02)
        self.assertTrue(math.isnan(shifts["y"][-1]))
        self.assertEqual(shifts["tmax-"][-1], -1.0)
        t["funds"]["SPY"]["rows"][0][1] += 1
        with self.assertRaises(ValueError):
            calibration(book, y, t, "SPY")
        with self.assertRaises(ValueError):
            calibration(book, y, comparison("etf-tencent-check-1", math.nan), "SPY")

    def test_independent_daily_features_and_future_prices(self):
        history = [
            ("d", 100, 100 + i % 7, 0.1 if i % 19 == 0 else 0, "") for i in range(126)
        ]
        model = locked_inputs()[1]
        levels = np.array([[104.01, 104.02, np.nan, 105.12]])

        def run():
            return score_path(history, model, 105.0, 0.25, levels)[0]

        first = run()
        for k in (0, 1, 3):
            features, _ = observations(
                history + [("today", 105.0, levels[0, k], 0.25, "")]
            )
            self.assertAlmostEqual(first[k], scalar(model, features[-1]), places=12)
        levels[0, 3] = 89.0
        np.testing.assert_array_equal(run()[:3], first[:3])
        self.assertTrue(math.isnan(first[2]))

    def test_compact_grid_retains_reversals(self):
        changed = np.column_stack(
            [
                (TICKS < -11) | ((TICKS >= 1) & (TICKS <= 4)) | (TICKS == 54),
                TICKS == 200,
            ]
        )
        self.assertEqual(
            pack_grid(changed),
            [[21, -200, -12], [21, 1, 4], [21, 54, 54], [22, 200, 200]],
        )

    def test_historical_membership_baseline_and_bell_exclusion(self):
        report = json.loads((STUDY.parent / "price-stress.json").read_bytes())
        index = json.loads((STUDY / "index.json").read_bytes())["days"]
        days = {
            d
            for d, p in index.items()
            if all(f["bars"] and not f["forward"] for f in p.values())
        }
        self.assertEqual(len(days), report["screened"])
        near = set()
        for path in sorted(STUDY.glob("????-??.json")):
            for day, pair in json.loads(path.read_bytes())["days"].items():
                if day not in days:
                    continue
                if any(
                    0.495 <= f["closeScore"] <= 0.505
                    or any(
                        v is not None and 495000 <= v < 505000
                        for v in f["scores"][20:-1]
                    )
                    for f in pair.values()
                ):
                    near.add(day)
                    for s, item in pair.items():
                        f = report["days"][day][s]
                        values = item["scores"]
                        self.assertEqual(len(values), report["days"][day]["bell"])
                        self.assertAlmostEqual(
                            item["closeScore"], f["close"], places=12
                        )
                        self.assertEqual(item["action"] in ("hold", "sell"), f["held"])
                        self.assertEqual(
                            [m for m, x in enumerate(values[20:-1], 21) if x is None],
                            f["missing"],
                        )
                        self.assertEqual(
                            [
                                m
                                for m, x in enumerate(values[20:-1], 21)
                                if x is not None and x < 500000
                            ],
                            [m for a, b in f["lows"] for m in range(a, b + 1)],
                        )
        self.assertEqual(near, set(report["days"]))
