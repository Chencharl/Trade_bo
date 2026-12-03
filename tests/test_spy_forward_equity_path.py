import copy
import unittest

from test_spy_forward_session_reviews import history
from etf_equity_path import equity_path
from etf_session_reviews import build


class EquityPathTest(unittest.TestCase):
    def setUp(self):
        self.reports = {"SPY": history("SPY", 1, 0), "VTI": history("VTI", 0, 1)}

    def path(self):
        return equity_path(build(self.reports), self.reports)["funds"]

    def test_closes_from_capital_drawdown_and_marks(self):
        weeks = build(self.reports)
        for symbol, path in self.path().items():
            days = [
                d
                for w in weeks.values()
                for d in w["days"]
                if d["funds"][symbol]["close"]
            ]
            self.assertEqual(
                [d["tradeDay"] for d in days], [m["date"] for m in path["marks"]]
            )
            for rule in ("model", "trend", "market"):
                equity = peak = 10000
                for d, m in zip(days, path["marks"]):
                    equity += d["funds"][symbol]["close"]["accounts"][rule]["net"]
                    peak = max(equity, peak)
                    self.assertAlmostEqual(m["close"]["value"][rule], equity)
                    self.assertAlmostEqual(
                        m["close"]["drawdown"][rule], equity / peak - 1
                    )
        self.assertNotEqual(self.path()["SPY"]["spells"], self.path()["VTI"]["spells"])

    def test_sale_to_buyback_reconciles_at_opens_with_dividend_reinvestment(self):
        model = [s for s in self.path()["SPY"]["spells"] if s["rule"] == "model"][0]
        self.assertEqual(
            (model["start"], model["buy"], model["phase"]),
            ("2026-12-07", "2026-12-09", "open"),
        )
        self.assertFalse(model["initial"])
        buy = 1.0002 * 1.0001
        q = 10000 / (100 * buy)
        new_hold = q + q / (100 * buy)
        self.assertAlmostEqual(model["avoided"], 2 * new_hold)
        self.assertAlmostEqual(
            model["missed"], q * (99 - 98) + q * (100 - 99) + new_hold * (99 - 98)
        )
        sale_cash = q * 98 * 0.9998 * 0.9999
        qty_bought = (sale_cash + q) / (99 * buy)
        self.assertAlmostEqual(model["net"], (qty_bought - new_hold) * 99)
        self.assertAlmostEqual(
            model["commission"],
            q * 98 * 0.9998 * 0.0001 + qty_bought * 99 * 1.0002 * 0.0001,
        )
        self.assertAlmostEqual(model["slippage"], (q * 98 + qty_bought * 99) * 0.0002)
        self.assertGreater(model["holdCosts"], 0)
        self.assertAlmostEqual(
            model["net"],
            model["avoided"]
            - model["missed"]
            - model["commission"]
            - model["slippage"]
            + model["holdCosts"],
        )
        spy = self.reports["SPY"]
        # A much higher closing price after the buyback cannot improve this exit's result.
        spy["events"][-1]["level"] *= 1.6
        self.assertIn(model, self.path()["SPY"]["spells"])

    def test_no_exit_before_fill_partial_open_and_initial_cash(self):
        saved = copy.deepcopy(self.reports["SPY"]["events"])
        for n in range(1, 9):
            self.reports["SPY"]["events"] = saved[:n]
            p = self.path()["SPY"]
            self.assertEqual(len(p["marks"]), n // 2)
            model = [s for s in p["spells"] if s["rule"] == "model"]
            if n < 4:
                self.assertEqual(model, [])
            else:
                self.assertEqual(len(model), 1)
                self.assertEqual(model[0]["phase"], "open" if n % 2 == 0 else "close")
                self.assertEqual(model[0]["buy"], None if n < 8 else "2026-12-09")
            if n % 2 == 0:
                self.assertIsNone(p["marks"][-1]["close"])
        start = next(s for s in self.path()["SPY"]["spells"] if s["initial"])
        self.assertEqual(
            (start["rule"], start["start"], start["buy"]),
            ("trend", "2026-12-04", "2026-12-07"),
        )
        self.assertGreater(start["holdCosts"], 0)

    def test_dividend_on_buyback_belongs_to_holder_during_cash_interval(self):
        old = next(s for s in self.path()["SPY"]["spells"] if s["rule"] == "model")
        r = self.reports["SPY"]
        e = r["events"][-2]
        e.update(distribution=2 * 100 / r["protocol"]["baseClose"], payable=e["date"])
        new = next(s for s in self.path()["SPY"]["spells"] if s["rule"] == "model")
        q = 10000 / (100 * 1.0002 * 1.0001)
        h = q + q / (100 * 1.0002 * 1.0001)
        self.assertAlmostEqual(new["net"] - old["net"], -2 * h)
        self.assertAlmostEqual(new["missed"] - old["missed"], 2 * h)
