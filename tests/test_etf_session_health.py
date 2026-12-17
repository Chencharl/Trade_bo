import json
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch, Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import etf_minute_forward as fw
import etf_session_health as health
import intraday_watch as watch
import etf_minute_audit as audit
from spy_forward import iso

DAY = "2026-12-15"
OPEN = datetime(2026, 12, 15, 14, 30, tzinfo=timezone.utc)
M = fw.MINUTE
CLOSE = OPEN + 390 * M
RECEIPT = OPEN + 20 * M + timedelta(seconds=18)
CAL = fw.get_calendar("XNYS", start="2026-12-01", end="2027-01-15")


def point(i, lag=8):
    at = OPEN + i * M
    return dict(
        at=iso(at),
        observedAt=iso(at + timedelta(seconds=lag)),
        price=100,
        digest="a" * 64,
    )


def day_book(omit=()):
    book = fw.initial(DAY, CAL)
    for s, f in book["funds"].items():
        f.update(receipt=iso(RECEIPT), seen=iso(RECEIPT), priceOnly=[])
        for i in range(1, 391):
            if s == "SPY" and i in omit:
                continue
            if i <= 20 or i == 390:
                f["priceOnly"].append(point(i))
            else:
                f["bars"].append(dict(point(i), score=0.6))
    return book


def ledgers():
    return {
        s: dict(
            protocol=health.PROTOCOLS[s],
            events=[
                dict(
                    date=DAY, phase="open", marketAt=iso(OPEN), recordedAt=iso(RECEIPT)
                )
            ],
        )
        for s in fw.SYMBOLS
    }


class FullSessionTest(unittest.TestCase):
    def test_lock_includes_weekend_break_and_skips_short_days(self):
        self.assertEqual(
            health.full_sessions(CAL, "2026-12-14", 5),
            ["2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-21"],
        )
        self.assertEqual(health.full_sessions(CAL, "2026-12-23", 1), ["2026-12-28"])
        self.assertTrue(fw.trading_window(CAL, OPEN - 48 * M))

    def test_cloud_starts_before_first_bar_and_recovers_a_failed_dispatch(self):
        now = [OPEN - 15 * M]

        def sleep(seconds):
            now[0] += timedelta(seconds=seconds)

        with patch.object(
            watch, "calendar_bounds", return_value=(iso(OPEN), iso(CLOSE))
        ), patch.object(
            watch, "request_worker", side_effect=[TimeoutError(), None]
        ) as request:
            watch.cloud_clock(clock=lambda: now[0], sleep=sleep, budget=6 * M)
            self.assertEqual(request.call_count, 2)
            self.assertTrue(
                all(
                    c.args[0] == "etf-minute-forward.yml" and c.args[1] < OPEN
                    for c in request.call_args_list
                )
            )

    def test_ledger_retry_respects_0950_delay_and_partial_delivery(self):
        missing = ledgers()
        missing["VTI"]["events"] = []
        with patch.object(audit, "ensure_worker") as request:
            audit.schedule(CAL, OPEN + 19 * M, missing)
            self.assertEqual(request.call_count, 1)
            request.reset_mock()
            audit.schedule(CAL, OPEN + 20 * M, missing)
            self.assertEqual(request.call_args.args[0], "spy-forward.yml")
            self.assertEqual(request.call_args.kwargs["cooldown"], 4)
            request.reset_mock()
            audit.schedule(CAL, OPEN + 21 * M, ledgers())
            self.assertEqual(request.call_count, 1)
            self.assertEqual(request.call_args.args[0], "etf-minute-forward.yml")

    def test_first_and_last_prices_eligible_for_coverage_only(self):
        f = day_book()["funds"]["SPY"]
        r = health.summarize_fund(f, OPEN, CLOSE, CLOSE, RECEIPT)
        self.assertEqual(
            (r["timely"], r["eligible"], r["scored"], r["flags"]), (390, 369, 369, [])
        )
        self.assertIsNone(r["gap"])
        self.assertEqual(
            health.review(day_book(), ledgers(), CLOSE + M)["expected"], 389
        )
        self.assertTrue(health.review(day_book(), ledgers(), CLOSE + 2 * M)["final"])
        # A 09:33 snapshot cannot see the 09:50 opening receipt.
        with self.assertRaisesRegex(ValueError, "Invalid opening"):
            health.review(day_book(), ledgers(), OPEN + 3 * M)
        before = {s: dict(v, events=[]) for s, v in ledgers().items()}
        self.assertEqual(
            health.review(fw.initial(DAY, CAL), before, OPEN + 3 * M)["expected"], 1
        )

    def test_disjoint_gaps_endpoints_ties_and_replay_exclusion(self):
        book = day_book((1, 2, 23, 24, 25, 388, 389, 390))
        book["funds"]["SPY"]["recovered"] = [point(i) for i in range(1, 391)]
        res = health.review(book, ledgers(), CLOSE + 2 * M)
        r = res["funds"]["SPY"]
        self.assertEqual((r["timely"], r["scored"], r["eligible"]), (382, 364, 369))
        self.assertEqual(r["gaps"], [[0, 2], [22, 3], [387, 3]])
        self.assertEqual(
            r["gap"], dict(start=iso(OPEN + 22 * M), end=iso(OPEN + 25 * M), minutes=3)
        )
        self.assertEqual(r["flags"], ["missing", "warningGap"])
        self.assertEqual(res["funds"]["VTI"]["timely"], 390)

    def test_delay_rank_and_absent_data_are_not_zero(self):
        f = dict(priceOnly=[point(i, i + 11) for i in range(1, 21)])
        r = health.summarize_fund(f, OPEN, CLOSE, OPEN + 20 * M, None)
        self.assertEqual((r["median"], r["p95"], r["flags"]), (21.5, 30, ["slow"]))
        r = health.summarize_fund({}, OPEN, CLOSE, CLOSE, None)
        self.assertEqual(
            (r["timely"], r["median"], r["p95"], r["gap"]["minutes"]),
            (0, None, None, 390),
        )
        self.assertEqual(r["flags"], ["missing", "lateOpen"])
        for items in [[point(1, 60)], [point(1), point(1)], [point(0)], [point(391)]]:
            with self.assertRaises(ValueError):
                health.summarize_fund(dict(priceOnly=items), OPEN, CLOSE, CLOSE, None)

    def test_price_feed_keeps_running_before_opening_on_failure_and_at_bell(self):
        now = [OPEN + M + timedelta(seconds=8)]

        class Clock(datetime):
            @classmethod
            def now(cls, tz):
                return now[0]

        def feed(s, **options):
            end = now[0].replace(second=0)
            return (
                dict(
                    meta=dict(
                        symbol=s,
                        regularMarketTime=int(end.timestamp()),
                        regularMarketPrice=98,
                        currency="USD",
                        exchangeTimezoneName="America/New_York",
                        instrumentType="ETF",
                        dataGranularity="1m",
                    ),
                    timestamp=[int((end - M).timestamp())],
                    indicators=dict(quote=[dict(close=[99], volume=[10])]),
                ),
                "a" * 64,
            )

        f = fw.initial(DAY, CAL)["funds"]["SPY"]
        with patch.object(fw, "datetime", Clock), patch.object(
            fw, "fetch_chart", side_effect=feed
        ), patch.object(fw, "read_public", side_effect=TimeoutError) as load:
            for i in [1, 1, 20, 21, 22]:
                now[0] = OPEN + i * M + timedelta(seconds=8)
                fw.capture("SPY", DAY, f, (OPEN, CLOSE), None)
            self.assertEqual(load.call_count, 3)
            now[0] = CLOSE + timedelta(seconds=8)
            f.update(receipt=iso(RECEIPT), seen=iso(RECEIPT))
            fw.capture(
                "SPY",
                DAY,
                f,
                (OPEN, CLOSE),
                (100, Mock(side_effect=AssertionError), RECEIPT),
            )
            self.assertEqual(f["bars"], [])
            self.assertEqual(
                [p["at"] for p in f["priceOnly"]],
                [iso(OPEN + i * M) for i in [1, 20, 21, 22, 390]],
            )
            self.assertFalse(any("score" in x for x in f["priceOnly"]))

    def test_final_audit_keeps_lost_days_and_retries_alert_without_changing_stats(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(
            health, "bot_issues", return_value=[]
        ), patch.object(
            health, "gh", side_effect=[TimeoutError(), None, None, None, None, None]
        ) as gh, patch.object(
            health, "publish_snapshot"
        ), patch.object(
            health, "summarize"
        ):
            root = Path(folder)
            for s, report in ledgers().items():
                (root / health.LEDGERS[s]).write_text(json.dumps(report))
            with self.assertRaisesRegex(RuntimeError, "alert delivery pending"):
                health.run(root, CLOSE + 2 * M, True)
            self.assertTrue(
                json.loads((root / health.FILE).read_bytes())["alertsPending"]
            )
            report = health.run(root, CLOSE + 3 * M, True)
            self.assertEqual(report["days"][DAY]["funds"]["SPY"]["gap"]["minutes"], 390)
            self.assertEqual(report["alerted"], [DAY])
            self.assertFalse(report["complete"])
            self.assertEqual(gh.call_args.kwargs["payload"]["assignees"], ["Chencharl"])
            last = CLOSE + timedelta(days=6, minutes=2)
            report = health.run(root, last, True)
            self.assertTrue(report["complete"])
            self.assertEqual(report["alerted"], health.PLAN["dates"])
            self.assertEqual(health.run(root, last + timedelta(days=1), True), report)
            self.assertEqual(gh.call_count, 6)

    def test_close_requests_audit_once_the_last_minute_is_due(self):
        with patch.object(health, "gh") as gh:
            sleep = Mock()
            health.request_close(CLOSE - M, sleep)
            gh.assert_not_called()
            health.request_close(CLOSE + M, sleep)
            sleep.assert_called_once_with(60)
            self.assertEqual(
                gh.call_args.args[:3], ("workflow", "run", "etf-minute-audit.yml")
            )
