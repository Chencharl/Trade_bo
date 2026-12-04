import copy
import json
import sys
import tempfile
import unittest
from datetime import date, timedelta
from pathlib import Path
from unittest.mock import patch

from test_spy_forward_recap import example

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from spy_forward import summarize
from etf_launch_recap import recap
from etf_session_reviews import TERMS, build, save_archive
from spy_forward_publish import git_blob


def history(symbol, model, trend):
    r = example(symbol, 100, 101, model, trend)
    base = r["protocol"]["baseClose"]
    prior, opening, first_close = r["events"]
    first_close.update(
        nextOpenAt="2026-12-07T14:30:00+00:00",
        signal={"probability": 0.40, "targets": {"model": 0, "trend": 1, "market": 1}},
    )
    for day, next_day, op, cl, div, missed in [
        ("07", "08", 98, 99, 1, True),
        ("08", "09", 100, 98, 0, False),
        ("09", "10", 99, 102, 0, False),
    ]:
        day = "2026-12-" + day
        next_day = "2026-12-" + next_day
        e = dict(
            opening,
            date=day,
            marketAt=day + "T14:30:00+00:00",
            recordedAt=day + "T14:53:00+00:00",
            level=op * 100 / base,
            distribution=div * 100 / base,
            payable=day if div else "",
        )
        c = dict(
            first_close,
            date=day,
            marketAt=day + "T21:00:00+00:00",
            recordedAt=(next_day + "T06:30:00+00:00")
            if missed
            else day + "T21:27:00+00:00",
            nextOpenAt=next_day + "T14:30:00+00:00",
            level=cl * 100 / base,
            signal=None if missed else prior["signal"],
        )
        r["events"].extend([e, c])
    return r


class SessionReviewsTest(unittest.TestCase):
    def setUp(self):
        self.reports = {"SPY": history("SPY", 1, 0), "VTI": history("VTI", 0, 1)}

    def test_publishes_real_collector_fill_shape_and_checks_opening_provenance(self):
        for report in self.reports.values():
            opening = report["events"][1]
            first_open = dict(
                opening,
                date="2026-12-03",
                distribution=0,
                payable="",
                marketAt="2026-12-03T14:30:00+00:00",
                recordedAt="2026-12-03T14:54:00+00:00",
            )
            report["events"].insert(0, first_open)
            report.update(summarize(report["events"], report["protocol"]))
        weeks = build(self.reports)
        dated = recap(self.reports)
        for s in self.reports:
            opening = weeks["2026-11-30"]["days"][0]["funds"][s]["open"]
            self.assertTrue(opening["ledgerFills"])
            self.assertEqual(
                opening["ledgerFills"], dated["funds"][s]["open"]["ledgerFills"]
            )
            self.assertEqual(opening["run"], "123")
        f = next(f for f in self.reports["VTI"]["fills"] if f["date"] == "2026-12-04")
        for field, value in (
            ("marketAt", "wrong"),
            ("recordedAt", "wrong"),
            ("run", "456"),
        ):
            with self.subTest(field=field), patch.dict(f, {field: value}):
                with self.assertRaisesRegex(ValueError, "Invalid original fill"):
                    build(self.reports)

    def test_overnight_sale_ex_dividend_and_reinvestment(self):
        first, next_week = build(self.reports).values()
        spy = first["days"][0]["funds"]["SPY"]
        old = recap(self.reports)["funds"]["SPY"]
        for k in ("model", "trend", "market"):
            for field in TERMS:
                self.assertAlmostEqual(
                    spy["close"]["accounts"][k][field],
                    old["close"]["accounts"][k][field],
                )
        monday, tuesday, wednesday, _ = next_week["days"]
        m = monday["funds"]["SPY"]
        q = 10000 / (100 * 1.0002 * 1.0001)
        self.assertEqual(monday["signalDay"], "2026-12-04")
        order = m["open"]["orders"]["model"]
        self.assertEqual(order["side"], "sell")
        self.assertAlmostEqual(order["shares"], q)
        self.assertEqual(order["heldShares"], 0)
        self.assertAlmostEqual(order["fillPrice"], 98 * 0.9998)
        self.assertAlmostEqual(order["commission"], q * 98 * 0.9998 * 0.0001)
        self.assertAlmostEqual(order["slippage"], q * 98 * 0.0002)
        costs = order["commission"] + order["slippage"]
        a = m["close"]["accounts"]["model"]
        self.assertAlmostEqual(a["net"], q * (98 - 101 + 1) - costs)
        self.assertAlmostEqual(a["etf"], q * (99 - 101 + 1))
        self.assertAlmostEqual(a["position"], -q)
        self.assertAlmostEqual(a["vsHold"], -q - costs)
        tue = tuesday["funds"]["SPY"]
        self.assertIsNone(tue["signal"]["targets"])
        self.assertEqual(tue["open"]["orders"]["model"]["side"], None)
        self.assertEqual(tue["open"]["orders"]["model"]["heldShares"], 0)
        self.assertEqual(tue["close"]["accounts"]["model"]["net"], 0)
        self.assertEqual(tue["open"]["orders"]["trend"]["shares"], 0)
        self.assertGreater(tue["open"]["orders"]["trend"]["heldShares"], 0)
        reinvest = tue["open"]["orders"]["market"]
        self.assertEqual(reinvest["side"], "reinvest")
        self.assertAlmostEqual(reinvest["shares"], q / (100 * 1.0002 * 1.0001))
        self.assertEqual(
            wednesday["funds"]["SPY"]["open"]["orders"]["model"]["side"], "buy"
        )

    def test_week_endpoint_reconciles_and_partial_fund_is_excluded(self):
        self.reports["VTI"]["events"].pop()  # Wednesday open only
        weeks = build(self.reports)
        w = weeks["2026-12-07"]
        self.assertEqual(w["commonCloses"], ["2026-12-07", "2026-12-08"])
        self.assertIsNone(w["days"][2]["difference"])
        self.assertIsNotNone(w["days"][2]["funds"]["SPY"]["close"])
        for rule in ("model", "trend", "market"):
            totals = w["totals"]
            for view in ("SPY", "VTI", "gap"):
                t = totals[view][rule]
                self.assertAlmostEqual(t["net"], t["etf"] + t["position"] + t["cost"])
                self.assertAlmostEqual(
                    t["vsHold"], t["net"] - totals[view]["market"]["net"]
                )
            self.assertAlmostEqual(
                totals["gap"][rule]["net"],
                totals["VTI"][rule]["net"] - totals["SPY"][rule]["net"],
            )
        # Model sold SPY at Monday's open; the unpaid Monday dividend belongs to Friday's shares.
        q = 10000 / (100 * 1.0002 * 1.0001)
        self.assertAlmostEqual(
            w["totals"]["SPY"]["model"]["net"], q * (98 * 0.9998 * 0.9999 + 1 - 101)
        )

    def test_append_only_phases_and_git_index(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)
            source = copy.deepcopy(self.reports)
            for report in source.values():
                report["events"] = report["events"][:2]
            save_archive(path, source)
            early = json.loads((path / "index.json").read_bytes())
            self.assertEqual((early["ready"], early["latest"]), (4, "2026-12-04"))
            save_archive(path, self.reports)
            files = {p.name: p.read_bytes() for p in path.iterdir()}
            index = json.loads(files["index.json"])
            self.assertEqual(index["pathBlob"], git_blob(files["path.json"]))
            self.assertEqual(index["latest"], "2026-12-09")
            for entry in index["weeks"]:
                self.assertEqual(
                    entry["blob"], git_blob(files[entry["week"] + ".json"])
                )
            save_archive(path, self.reports)
            self.assertEqual(files, {p.name: p.read_bytes() for p in path.iterdir()})
            with self.assertRaises(ValueError):
                save_archive(path, source)
            self.reports["SPY"]["events"][2]["level"] += 2
            with self.assertRaises(ValueError):
                save_archive(path, self.reports)

    def test_early_close_and_holiday_use_receipt_clocks(self):
        days = [
            (date(2026, 12, 4) + timedelta(days=n)).isoformat()
            for n in range(21)
            if (date(2026, 12, 4) + timedelta(days=n)).weekday() < 5
        ]
        for r in self.reports.values():
            prior, opening, close = r["events"][:3]
            r["events"] = [prior]
            for day, next_day in zip(days, days[1:] + ["2026-12-28"]):
                closing_hour = "18" if day == "2026-12-24" else "21"
                r["events"].extend(
                    [
                        dict(
                            opening,
                            date=day,
                            marketAt=day + "T14:30:00+00:00",
                            recordedAt=day + "T14:54:00+00:00",
                            distribution=0,
                            payable="",
                        ),
                        dict(
                            close,
                            date=day,
                            marketAt=day + "T" + closing_hour + ":00:00+00:00",
                            recordedAt=day + "T" + closing_hour + ":29:00+00:00",
                            nextOpenAt=next_day + "T14:30:00+00:00",
                        ),
                    ]
                )
        weeks = build(self.reports)
        self.assertEqual(
            weeks["2026-12-21"]["days"][-1]["funds"]["SPY"]["close"]["marketAt"],
            "2026-12-24T18:00:00+00:00",
        )
        holiday = weeks["2026-12-28"]["days"][0]
        self.assertEqual(holiday["signalDay"], "2026-12-24")
        self.assertIsNone(holiday["difference"])
