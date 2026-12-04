import copy
import sys
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from exchange_calendars import get_calendar
import etf_signal_alerts as alerts
from etf_session_reviews import fund_days
from etf_signal_evidence import explain, review_times, trend_evidence
from spy_forward import VTI_LOCK, append_events, due, locked_inputs
from spy_study import month_rules
from test_spy_forward_session_reviews import history


class SignalEvidenceTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cal = get_calendar("XNYS", start="2026-11-01", end="2028-02-01")

    def test_open_close_month_end_and_exchange_holidays(self):
        for day, opening in [
            ("2026-12-04", "2026-12-07T14:30"),
            ("2026-12-24", "2026-12-28T14:30"),
            ("2026-12-31", "2027-01-04T14:30"),
            ("2027-03-12", "2027-03-15T13:30"),
            ("2027-01-15", "2027-01-19T14:30"),
        ]:
            self.assertTrue(
                review_times(self.cal, day)["nextOpenAt"].startswith(opening)
            )
        self.assertEqual(
            review_times(self.cal, "2026-12-23")["dailyReview"][:16], "2026-12-24T18:00"
        )
        self.assertEqual(
            review_times(self.cal, "2026-12-31")["monthlyReview"][:16],
            "2027-01-29T21:00",
        )
        self.assertFalse(
            due(
                self.cal,
                [{"date": "2026-12-24", "phase": "close"}],
                datetime.fromisoformat("2026-12-25T22:00:00+00:00"),
            )
        )

    def test_explanation_agrees_with_actual_rule_across_thresholds_and_carries(self):
        for levels in [
            [100] * 8 + [105, 98],
            [100] * 7 + [110, 99, 98],
            [100] * 10,
            [120] * 7 + [90, 80, 85, 87],
            [100] * 7 + [90, 80, 70, 60, 91],
        ]:
            days = [f"2026-{i + 1:02}-15" for i in range(len(levels))]
            rows = [(d,) for d in days] + [("2027-01-15",)]
            raw, gate = month_rules(rows, levels + [100])
            tr = trend_evidence(
                list(zip(days, levels)), 100, raw[-1], raw[-2], gate[-1]
            )
            floor, ceiling = levels[-3], sum(levels[-9:]) / 9
            self.assertAlmostEqual(tr["floor"], floor / 100 - 1)
            self.assertAlmostEqual(tr["ceiling"], ceiling / 100 - 1)
            for x in [
                50,
                floor - 0.01,
                floor,
                floor + 0.01,
                ceiling - 0.01,
                ceiling + 0.01,
                150,
            ]:
                _, g = month_rules(rows + [("2027-02-15",)], levels + [x, x])
                if tr["nextRule"] == "exit-band":
                    expected = int(not floor <= x <= ceiling)
                elif tr["nextRule"] == "buy-below":
                    expected = int(x < floor)
                else:
                    expected = 1
                self.assertEqual(g[-1], expected, (levels, tr, x))

    def test_opening_cannot_change_the_previous_signal_evidence(self):
        seed, model = locked_inputs(VTI_LOCK)
        bars = {d: (d, 360, 363, 0, "") for d in ("2026-12-03", "2026-12-04")}
        now = datetime.fromisoformat("2026-12-03T21:27:00+00:00")
        events = append_events(
            self.cal,
            [],
            due(self.cal, [], now, VTI_LOCK),
            bars,
            {"quoteThrough": now.isoformat()},
            now,
            None,
            seed,
            model,
            VTI_LOCK,
        )
        report = {"protocol": VTI_LOCK, "events": events}
        initial = explain(report, "VTI", self.cal)
        self.assertEqual(
            initial["signal"]["probability"], events[-1]["signal"]["probability"]
        )
        now = datetime.fromisoformat("2026-12-04T14:53:00+00:00")
        report["events"] = append_events(
            self.cal,
            events,
            due(self.cal, events, now, VTI_LOCK),
            bars,
            {"quoteThrough": now.isoformat()},
            now,
            None,
            seed,
            model,
            VTI_LOCK,
        )
        report["events"][-1]["level"] *= 1.5
        self.assertEqual(explain(report, "VTI", self.cal), initial)
        report["events"][-2]["signal"] = None
        self.assertIsNone(explain(report, "VTI", self.cal)["signal"])


class SignalAlertsTest(unittest.TestCase):
    def test_changes_fill_check_and_retry(self):
        report = history("SPY", 1, 0)
        # Dec 4 sets the starting position. Dec 7 is missed. Dec 8 changes both.
        before = copy.deepcopy(report)
        before["events"] = before["events"][:-2]
        messages = alerts.notices(before, "SPY")
        self.assertEqual(list(messages), ["SPY paper signal · 2026-12-08 close"])
        self.assertIn("Model: buy back", next(iter(messages.values())))
        self.assertIn("Trend filter: sell to cash", next(iter(messages.values())))
        self.assertIn("2026-12-09 09:30 EST", next(iter(messages.values())))
        full = alerts.notices(report, "SPY")
        check = full["SPY paper fill check · 2026-12-09 open"]
        self.assertIn("Model: buy", check)
        self.assertIn("Trend filter: sell", check)
        self.assertIn("commission $", check)
        self.assertIn("slippage $", check)
        posted = set()

        def post(*args, payload):
            self.assertEqual(payload["assignees"], ["Chencharl"])
            self.assertNotIn(payload["title"], posted)
            posted.add(payload["title"])

        with (
            patch.object(alerts, "bot_issue_titles", side_effect=lambda: posted.copy()),
            patch.object(alerts, "gh", side_effect=post),
        ):
            alerts.notify_changes(before, "SPY")
            alerts.notify_changes(report, "SPY")
            alerts.notify_changes(report, "SPY")
        self.assertEqual(posted, set(full))

    def test_no_change_no_notification_and_discrepancy_is_visible(self):
        report = history("VTI", 0, 1)
        with patch.object(alerts, "bot_issue_titles") as api:
            alerts.notify_changes(report, "VTI")
            api.assert_not_called()
        report = history("SPY", 1, 0)
        days = fund_days(report, "SPY")
        order = days["2026-12-09"]["open"]["orders"]["model"]
        order["commission"] += 0.05
        with patch.object(alerts, "fund_days", return_value=days):
            self.assertIn(
                "Model: discrepancy",
                alerts.notices(report, "SPY")["SPY paper fill check · 2026-12-09 open"],
            )
