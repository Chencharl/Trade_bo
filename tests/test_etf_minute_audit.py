import json
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import etf_minute_audit as audit
import etf_minute_forward as fw
from etf_sampling import parse_minute_bars

DAY = "2026-12-10"
BASE = datetime(2026, 12, 10, 14, 30, tzinfo=timezone.utc)
END = BASE + 390 * fw.MINUTE
CAL = fw.get_calendar("XNYS", start="2026-12-01", end="2027-07-08")


def stamp(m):
    return fw.iso(BASE + m * fw.MINUTE)


class MinuteAuditTests(unittest.TestCase):
    def setUp(self):
        self.book = fw.initial(DAY, CAL)
        self.open = BASE + timedelta(minutes=26, seconds=35)
        self.reports = {s: {} for s in fw.SYMBOLS}
        self.basis = (100, lambda x: x * 0 + 0.4, self.open)

    def test_half_day_dst_and_out_of_hours_gate(self):
        for t, active in [
            ("2026-12-10T09:30:26+00:00", False),
            ("2026-12-11T10:53:21+00:00", False),
            ("2026-12-12T15:30:00+00:00", False),
            ("2026-12-25T15:30:00+00:00", False),
            ("2026-12-24T17:59:59+00:00", True),
            ("2026-12-24T18:00:00+00:00", False),
            ("2027-07-06T13:15:00+00:00", True),
            ("2027-07-06T20:00:00+00:00", False),
        ]:
            self.assertEqual(
                fw.trading_window(CAL, datetime.fromisoformat(t)), active, t
            )
        self.assertEqual(
            audit.due_times(BASE, END, END + fw.MINUTE, self.open),
            [stamp(i) for i in range(27, 390)],
        )
        self.assertEqual(
            audit.due_times(BASE, END, BASE + 28 * fw.MINUTE, self.open), []
        )
        self.assertEqual(
            audit.due_times(BASE, END, BASE + 29 * fw.MINUTE, self.open), [stamp(27)]
        )
        self.assertEqual(audit.due_times(BASE, END, END + fw.MINUTE, None), [])

    def test_zero_after_grace_is_a_failure_but_one_healthy_feed_can_continue(self):
        now = BASE + 31 * fw.MINUTE
        with self.assertRaisesRegex(RuntimeError, "opening receipt"):
            fw.check_progress(self.book, now, BASE)
        f = self.book["funds"]["SPY"]
        f.update(receipt=fw.iso(self.open), seen=fw.iso(self.open))
        with self.assertRaisesRegex(RuntimeError, "no fresh"):
            fw.check_progress(self.book, now, BASE)
        fw.append_bar(f, (BASE, END), now, (now, 110), 0.8, "a" * 64)
        fw.check_progress(self.book, now, BASE)
        with self.assertRaisesRegex(RuntimeError, "VTI"):
            fw.check_progress(self.book, now, BASE, final=True)

    def test_deduplicate_dispatch_queue_handoff_and_retry_missing_opens(self):
        now = BASE + 60 * fw.MINUTE
        with patch.object(audit, "ensure_worker") as dispatch:
            audit.schedule(CAL, now, {"SPY": {"events": []}, "VTI": {"events": []}})
            self.assertEqual(
                [c.args[0] for c in dispatch.call_args_list],
                ["etf-minute-forward.yml", "spy-forward.yml"],
            )
            dispatch.reset_mock()
            audit.schedule(CAL, END, self.reports)
            dispatch.assert_not_called()
        active = dict(status="in_progress", createdAt=stamp(50))
        for runs, should in [
            ([], True),
            ([active], False),
            ([dict(active, createdAt=stamp(-150))], True),
            ([active, dict(active, status="pending")], False),
        ]:
            with patch.object(audit, "gh", return_value=json.dumps(runs)) as gh:
                audit.ensure_worker("etf-minute-forward.yml", now, handoff=True)
                self.assertEqual(gh.call_count, 2 if should else 1)
        with patch.object(
            audit,
            "gh",
            return_value=json.dumps([dict(status="completed", createdAt=stamp(57))]),
        ) as gh:
            audit.ensure_worker("spy-forward.yml", now, cooldown=10)
            self.assertEqual(gh.call_count, 1)

    def test_replay_after_outage_retries_missing_bars_without_rewriting_live_history(
        self,
    ):
        now = BASE + 32 * fw.MINUTE
        old = json.dumps(self.book)
        calls = []

        def fetch(s, start, end, *, require_volume):
            self.assertTrue(require_volume)
            calls.append(s)
            if len(calls) == 1:
                raise TimeoutError()
            return {
                stamp(i): float(90 + i)
                for i in range(25, 33)
                if len(calls) > 2 or i != 29
            }, "a" * 64

        with tempfile.TemporaryDirectory() as folder, patch.object(
            audit, "model_at_open", return_value=self.basis
        ), patch.object(audit, "notify") as notify:
            root = Path(folder)
            path = root / "minute-coverage" / (DAY + ".json")

            def run():
                return audit.audit_day(
                    root, self.book, self.reports, now, fetch=fetch, clock=lambda: now
                )

            errors = run()
            self.assertTrue(any("TimeoutError" in e for e in errors))
            first = json.loads(path.read_bytes())["funds"]
            self.assertEqual(first["SPY"]["unfilled"], 4)
            self.assertEqual(first["VTI"]["unfilled"], 1)
            self.assertEqual(len(run()), 2)
            data = path.read_bytes()
            for f in json.loads(data)["funds"].values():
                self.assertEqual(
                    (f["timely"], f["expected"], f["missing"], f["unfilled"]),
                    (0, 4, 4, 0),
                )
                self.assertEqual(set(f["recovered"]), {stamp(i) for i in range(27, 31)})
                self.assertTrue(f["stalled"])
            run()
            self.assertEqual(data, path.read_bytes())
            self.assertEqual(len(calls), 4)
            self.assertEqual(old, json.dumps(self.book))
            self.assertFalse(list(fw.pending(self.book)))
            notify.assert_not_called()

    def test_overdue_notice_is_one_per_session_and_patches_only_when_changed(self):
        f = dict(overdue=True, missing=0, unfilled=0)
        r = dict(day=DAY, funds={"SPY": f, "VTI": f})
        with patch.object(audit, "bot_issues", return_value=[]) as known, patch.object(
            audit, "gh"
        ) as gh:
            audit.notify(r)
            payload = gh.call_args.kwargs["payload"]
            self.assertIn("VTI", payload["body"])
            self.assertEqual(payload["assignees"], ["Chencharl"])
            known.return_value = [dict(payload, number=200)]
            audit.notify(r)
            self.assertEqual(gh.call_count, 1)
            f.update(overdue=False, missing=5, unfilled=1)
            audit.notify(r)
            self.assertEqual(gh.call_args.args[2], "PATCH")
            self.assertIn("4 recovered", gh.call_args.kwargs["payload"]["body"])

    def test_volume_filter_rejects_empty_intervals(self):
        chart = dict(
            meta=dict(
                symbol="SPY",
                currency="USD",
                exchangeTimezoneName="America/New_York",
                instrumentType="ETF",
                dataGranularity="1m",
            ),
            timestamp=[int(BASE.timestamp() + 60 * i) for i in range(3)],
            indicators=dict(quote=[dict(close=[99, 100, 101], volume=[None, 0, 5])]),
        )
        raw = json.dumps(dict(chart=dict(result=[chart])))
        self.assertEqual(
            parse_minute_bars(raw, "SPY", BASE, END, require_volume=True),
            {stamp(3): 101},
        )
