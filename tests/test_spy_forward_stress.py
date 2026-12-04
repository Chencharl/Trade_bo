import copy
import json
import sys
import unittest
from datetime import timedelta
from pathlib import Path
from unittest.mock import patch

import numpy as np
from exchange_calendars import get_calendar

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from etf_stress import build, PATHS, next_close, projected_scores, replay_path
from spy_forward import PROTOCOLS, append_events, due, iso, locked_inputs
from spy_study import observations, predict


class StressTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.paths = json.loads(PATHS.read_bytes())
        cls.reports = {}
        cal = get_calendar("XNYS", start="2026-11-25", end="2027-01-15")
        for s, lock in PROTOCOLS.items():
            seed, model = locked_inputs(lock)
            events = []
            for day in cal.sessions_in_range(lock["firstSignal"], "2026-12-04"):
                d = str(day.date())
                now = cal.session_close(d).to_pydatetime() + timedelta(minutes=27)
                prices = {
                    d: (
                        d,
                        lock["baseClose"],
                        lock["baseClose"] * (1 + day.day / 10000),
                        0,
                        "",
                    )
                }
                events = append_events(
                    cal,
                    events,
                    due(cal, events, now, lock),
                    prices,
                    {"quoteThrough": iso(now)},
                    now,
                    None,
                    seed,
                    model,
                    lock,
                )
            cls.reports[s] = {"events": events, "protocol": lock}

    def test_forecast_uses_common_close_and_skips_unavailable_targets(self):
        original = build(self.reports, self.paths)
        self.assertEqual(
            original["days"],
            [
                "2026-12-07",
                "2026-12-08",
                "2026-12-09",
                "2026-12-10",
                "2026-12-11",
                "2026-12-14",
            ],
        )
        changed = copy.deepcopy(self.reports)
        changed["SPY"]["events"].append(
            dict(changed["SPY"]["events"][-2], date="2026-12-07", level=900)
        )
        self.assertEqual(original, build(changed, self.paths))
        changed["VTI"]["events"][-1]["signal"] = None
        self.assertIsNone(build(changed, self.paths)["funds"]["VTI"])
        changed["VTI"]["events"].pop()
        self.assertIsNone(build(changed, self.paths))
        changed = copy.deepcopy(self.reports)
        changed["SPY"]["events"][-1]["signal"]["probability"] = 0.1234
        with self.assertRaises(ValueError):
            build(changed, self.paths)

    def test_custom_scores_match_frozen_daily_features_with_dividends(self):
        seed, model = locked_inputs(PROTOCOLS["VTI"])
        rows = [(d, v, v, 0, "") for d, v in seed["history"]] + [
            ("2026-12-03", 99, 100, 1.5, "2026-12-09")
        ]
        rr = next_close(rows, model)
        for g, i in [
            (-0.1, 0.05),
            (-0.0275, 0),
            (0, -0.0275),
            (0.025, -0.0375),
            (0, 0),
        ]:
            op = rows[-1][2] * (1 + g)
            x, _ = observations(rows + [("2026-12-04", op, op * (1 + i), 0, "")])
            expect = float(predict(model, x[-1:])[0])
            self.assertAlmostEqual(
                projected_scores(rows, model, np.array([g]), np.array([i]))[0],
                expect,
                places=12,
            )
            self.assertEqual(
                rr["grid"][round((g * 10000 + 1000) / 25)][
                    round((i * 10000 + 1000) / 25)
                ],
                int(expect * 1e6),
            )
        for leg, bp in rr["thresholds"].items():
            if bp:
                for drop, sell in [(bp - 1, False), (bp, True)]:
                    g = -drop / 10000 if leg == "gap" else 0
                    i = -drop / 10000 if leg == "intraday" else 0
                    op = 100 * (1 + g)
                    x, _ = observations(
                        rows + [("2026-12-04", op, op * (1 + i), 0, "")]
                    )
                    self.assertEqual(predict(model, x[-1:])[0] < 0.5, sell)

    def test_first_exit_only_and_actual_next_open_costs(self):
        seed, model = locked_inputs(PROTOCOLS["SPY"])
        rows = [(d, v, v, 0, "") for d, v in seed["history"]]
        dates = ["a", "b", "c", "d", "e", "f"]
        legs = {"gap": [-0.08, 0.05, 0, 0, 0, -0.12], "intraday": [-0.02, 0, 0, 0, 0]}

        def run(scores, held=True):
            with patch("etf_stress.predict", return_value=np.array(scores)):
                return replay_path(
                    rows, model, legs, dates, 200, PROTOCOLS["SPY"], held
                )

        for ix in (0, 4):
            scores = [0.5] * 5
            scores[ix] = 0.499999999
            result = run(scores)
            sale = result["sale"]
            self.assertEqual(sale["day"], dates[ix + 1])
            open_factor = 0.92 * 0.98 * 1.05 * (0.88 if ix == 4 else 1)
            self.assertAlmostEqual(sale["openPrice"], 200 * open_factor)
            self.assertAlmostEqual(
                sale["net"] * 10000, 50 * sale["openPrice"] * 0.9998 * 0.9999 - 10000
            )
            self.assertAlmostEqual(
                sale["net"],
                sale["signalMove"] + sale["waitMove"] - sale["slip"] - sale["fee"],
            )
            self.assertIsNone(run(scores, False)["sale"])
        self.assertIsNone(run([0.5] * 5)["sale"])
        actual = replay_path(rows, model, legs, dates, 200, PROTOCOLS["SPY"], True)
        legs["gap"][-1] = 0.5
        legs["intraday"][3] = 0.3
        later = replay_path(rows, model, legs, dates, 200, PROTOCOLS["SPY"], True)
        self.assertEqual(later["steps"][:3], actual["steps"][:3])
