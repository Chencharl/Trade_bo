import copy
import json
import sys
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from exchange_calendars import get_calendar
from spy_forward import (
    VTI_LOCK,
    LOCK,
    append_events,
    due,
    locked_inputs,
    report,
    verify,
)
from spy_forward_source import market, vti_distributions
from spy_opening_check import check


class VtiForwardTest(unittest.TestCase):
    def test_same_model_separate_signals_receipts_and_prices(self):
        cal = get_calendar("XNYS", start="2026-11-01", end="2027-01-02")
        seed, model = locked_inputs(VTI_LOCK)
        spy_seed, spy_model = locked_inputs(LOCK)
        self.assertEqual(model, spy_model)
        self.assertNotEqual(seed["history"], spy_seed["history"])
        self.assertEqual(seed["end"], "2026-12-02")
        self.assertEqual(VTI_LOCK["modelHash"], LOCK["modelHash"])
        for key in ("feeBp", "slipBp", "capital", "threshold"):
            self.assertEqual(VTI_LOCK[key], LOCK[key])
        bars = {
            "2026-12-03": ("2026-12-03", 365, 367, 0, ""),
            "2026-12-04": ("2026-12-04", 370, 360, 0, ""),
        }

        def add(previous, now, prices=bars):
            now = datetime.fromisoformat(now).replace(tzinfo=timezone.utc)
            return append_events(
                cal,
                previous,
                due(cal, previous, now, VTI_LOCK),
                prices,
                {"quoteThrough": now.isoformat()},
                now,
                None,
                seed,
                model,
                VTI_LOCK,
            )

        self.assertEqual(add([], "2026-12-02T23:00"), [])
        closed = add([], "2026-12-03T21:27")
        changed = copy.deepcopy(bars)
        changed["2026-12-03"] = ("2026-12-03", 365, 315, 0, "")
        other = add([], "2026-12-03T21:27", changed)
        self.assertNotEqual(
            closed[-1]["signal"]["probability"], other[-1]["signal"]["probability"]
        )
        opened = add(closed, "2026-12-04T14:55")
        r = report(cal, opened, lock=VTI_LOCK)
        verify(cal, r, seed, model, VTI_LOCK)
        self.assertIn("Hold VTI", check(r))
        held = next(f for f in r["fills"] if f["rule"] == "market")
        self.assertAlmostEqual(held["shares"], 10000 / (370 * 1.0002 * 1.0001))
        self.assertAlmostEqual(held["fillPrice"], 370 * 1.0002)
        self.assertEqual(opened[:2], closed)
        late = report(cal, add([], "2026-12-04T14:55"), lock=VTI_LOCK)
        self.assertIsNone(late["events"][1]["signal"])
        self.assertEqual([f["rule"] for f in late["fills"]], ["market"])
        with self.assertRaises(ValueError):
            verify(cal, r, spy_seed, spy_model, LOCK)

    def test_vti_rejects_a_spy_quote_or_an_unconfirmed_ex_date(self):
        day = "2026-12-04"
        stamp = int(datetime.fromisoformat(day + "T14:30:00+00:00").timestamp())
        data = {
            "meta": {
                "symbol": "SPY",
                "currency": "USD",
                "exchangeTimezoneName": "America/New_York",
                "regularMarketTime": stamp,
            },
            "timestamp": [stamp],
            "events": {"dividends": {"one": {"date": stamp}}},
            "indicators": {"quote": [{"open": [200], "close": [201]}]},
        }
        issuer = json.dumps(
            [{"exDividendDate": "2026-09-28", "amount": 1, "payableDate": "2026-09-30"}]
        ).encode()
        with (
            patch("spy_forward_source.quotes", return_value=(data, "x")),
            patch("spy_forward_source.get", return_value=issuer),
        ):
            with self.assertRaisesRegex(ValueError, "instrument"):
                market(day, day, [day], "VTI")
            data["meta"]["symbol"] = "VTI"
            with self.assertRaisesRegex(ValueError, "ex-dates"):
                market(day, day, [day], "VTI")

    def test_vanguard_pay_dates_and_multiple_components(self):
        def row(amount, pay):
            return {
                "exDividendDate": "2026-12-04",
                "payableDate": pay,
                "amount": amount,
            }

        def parse(rows):
            return vti_distributions(
                json.dumps(rows).encode(), "2026-12-01", "2026-12-04"
            )

        self.assertEqual(
            parse([row(1.25, "2026-12-09"), row(0.25, "2026-12-09")]),
            {"2026-12-04": (1.5, "2026-12-09")},
        )
        for rows in (
            [],
            [row(1, "2026-12-03")],
            [row(float("nan"), "2026-12-09")],
            [row(1, "2026-12-09"), row(0.2, "2026-12-10")],
        ):
            with self.assertRaises(ValueError):
                parse(rows)
