import copy
import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch
from subprocess import CalledProcessError, TimeoutExpired

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
from etf_launch_recap import FILENAME, recap, preserve
from spy_forward_publish import git_blob, publish_snapshot


def example(symbol, op, close, model, trend):
    r = json.loads(
        (
            ROOT / "public/research" / (symbol.lower() + "-forward-start.json")
        ).read_bytes()
    )
    base = r["protocol"]["baseClose"]

    def event(day, phase, price):
        clock = day + ("T14:30:00+00:00" if phase == "open" else "T21:00:00+00:00")
        return dict(
            date=day,
            phase=phase,
            level=100 * price / base,
            marketAt=clock,
            recordedAt=clock.replace(":30:00", ":53:00")
            if phase == "open"
            else clock.replace(":00:00+", ":27:00+"),
            run="123",
        )

    signal = event("2026-12-03", "close", op * 1.2)
    signal.update(
        signal=dict(
            probability=0.7 if model else 0.3,
            targets=dict(model=model, trend=trend, market=1),
        ),
        nextOpenAt="2026-12-04T14:30:00+00:00",
    )
    # Ex-dividend at the first open. No matched account owns shares the night before.
    opening = dict(
        event("2026-12-04", "open", op), distribution=3, payable="2026-12-10"
    )
    r["events"] = [signal, opening, event("2026-12-04", "close", close)]
    return r


class LaunchRecapTest(unittest.TestCase):
    def setUp(self):
        self.reports = {
            "SPY": example("SPY", 100, 110, 1, 0),
            "VTI": example("VTI", 50, 49, 0, 1),
        }

    def test_reconciles_opposite_positions_and_both_hold_controls(self):
        r = recap(self.reports)
        cost_factor = (1 + 0.0002) * (1 + 0.0001)
        spy_qty = 10000 / (100 * cost_factor)
        vti_qty = 10000 / (50 * cost_factor)
        fee = spy_qty * 100.02 * 0.0001
        slip = spy_qty * 0.02
        cost = fee + slip
        spy = r["funds"]["SPY"]
        self.assertAlmostEqual(spy["open"]["orders"]["model"]["shares"], spy_qty)
        self.assertAlmostEqual(spy["open"]["orders"]["model"]["commission"], fee)
        self.assertAlmostEqual(spy["open"]["orders"]["model"]["slippage"], slip)
        self.assertEqual(spy["open"]["ledgerFills"], [])
        self.assertAlmostEqual(
            spy["close"]["accounts"]["model"]["net"], spy_qty * 110 - 10000
        )
        self.assertEqual(spy["close"]["accounts"]["model"]["vsHold"], 0)
        self.assertAlmostEqual(
            r["funds"]["VTI"]["close"]["accounts"]["model"]["vsHold"],
            10000 - vti_qty * 49,
        )
        d = r["difference"]
        self.assertAlmostEqual(d["model"]["etf"], -vti_qty - 10 * spy_qty)
        self.assertAlmostEqual(d["model"]["position"], vti_qty)
        self.assertAlmostEqual(d["model"]["cost"], cost)
        self.assertAlmostEqual(d["model"]["net"], 10000 - spy_qty * 110)
        self.assertAlmostEqual(d["trend"]["position"], 10 * spy_qty)
        self.assertAlmostEqual(d["trend"]["cost"], -cost)
        for k in d:
            self.assertAlmostEqual(
                d[k]["net"], d[k]["etf"] + d[k]["position"] + d[k]["cost"]
            )
            self.assertAlmostEqual(d[k]["vsHold"], d[k]["net"] - d["market"]["net"])

    def test_partial_receipts_missed_signal_and_future_invariance(self):
        original = self.reports["VTI"]["events"]
        for count in range(4):
            self.reports["VTI"]["events"] = original[:count]
            r = recap(self.reports)
            phases = r["funds"]["VTI"]
            self.assertEqual(
                [x is not None for x in phases.values()],
                [count > 0, count > 1, count > 2],
            )
            self.assertEqual(r["difference"] is not None, count == 3)
            self.assertIsNotNone(r["funds"]["SPY"]["close"])
        completed = copy.deepcopy(r)
        self.reports["VTI"]["accounts"]["market"]["ending"] = 2e8
        self.reports["VTI"]["events"].append(
            dict(date="2027-01-06", phase="close", level=1)
        )
        self.assertEqual(recap(self.reports), completed)
        original[0].update(signal=None, recordedAt="2026-12-04T06:40:00+00:00")
        self.reports["VTI"]["events"] = original
        missed = recap(self.reports)
        self.assertIsNone(missed["funds"]["VTI"]["signal"]["targets"])
        self.assertEqual(missed["funds"]["VTI"]["open"]["orders"]["trend"]["shares"], 0)
        self.assertGreater(
            missed["funds"]["VTI"]["open"]["orders"]["market"]["shares"], 0
        )
        with self.assertRaises(ValueError):
            preserve(completed, missed)
        with self.assertRaises(ValueError):
            original[0]["signal"] = {
                "probability": 0.8,
                "targets": {"model": 1, "trend": 1, "market": 1},
            }
            recap(self.reports)

    def test_matched_buys_are_distinct_from_an_older_ledger_sell(self):
        r = self.reports["SPY"]
        o = r["events"][1]
        r["fills"] = [
            dict(
                rule="trend",
                date=o["date"],
                marketAt=o["marketAt"],
                recordedAt=o["recordedAt"],
                run=o["run"],
                side="sell",
                shares=5,
                fillPrice=99.98,
                commission=0.04999,
                slippage=0.10,
            )
        ]
        arm = recap(self.reports)["funds"]["SPY"]["open"]
        self.assertEqual(arm["ledgerFills"][0]["side"], "sell")
        self.assertEqual(arm["orders"]["trend"]["shares"], 0)
        before = recap(self.reports)
        r["events"].pop()
        with self.assertRaises(ValueError):
            preserve(before, recap(self.reports))

    def test_first_publication_can_retry_without_overwriting(self):
        data = b'{"example":1}'
        missing = CalledProcessError(1, "gh", stderr="Not Found (HTTP 404)")
        with (
            patch(
                "spy_forward_publish.gh",
                side_effect=[missing, TimeoutExpired("gh", 45), git_blob(data)],
            ) as gh,
            patch("spy_forward_publish.time.sleep"),
        ):
            publish_snapshot(FILENAME, data, None, "recap")
            writes = [c for c in gh.call_args_list if "PUT" in c.args]
            self.assertEqual(len(writes), 1)
            self.assertNotIn("sha", writes[0].kwargs["payload"])
        with patch("spy_forward_publish.gh", return_value="another-blob"):
            with self.assertRaises(ValueError):
                publish_snapshot(FILENAME, data, None, "recap")
