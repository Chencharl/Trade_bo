import json
from concurrent.futures import Future
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import etf_minute_forward as fw
import etf_forward_checks as checks
import etf_service as service

DAY = "2026-12-10"
UTC = timezone.utc
BASE = datetime(2026, 12, 10, 15, 0, tzinfo=UTC)
SESSION = (BASE - timedelta(minutes=30), BASE + timedelta(hours=6))
CAL = fw.get_calendar("XNYS", start="2026-11-01", end="2027-01-05")


def point(f, m, price, score, delay=3):
    at = BASE + timedelta(minutes=m)
    fw.append_bar(
        f, SESSION, at + timedelta(seconds=delay), (at, price), score, "a" * 64
    )


class ForwardMinuteTests(unittest.TestCase):
    def setUp(self):
        self.book = fw.initial(DAY, CAL)
        self.f = self.book["funds"]["SPY"]
        self.f.update(
            receipt=(BASE - timedelta(minutes=5)).isoformat(),
            seen=(BASE - timedelta(microseconds=1)).isoformat(),
        )

    def test_deadline_breach_recovery_then_gap_and_independent_second_run(self):
        for i in range(6):
            point(self.f, i, 100 - i, 0.499999999)
        point(self.f, 6, 98, 0.5)
        point(self.f, 7, 97, 0.4)
        # Even one missing minute splits this stretch.
        for i in range(9, 15):
            point(self.f, i, 100 + i, 0.45)
        fw.advance(self.book, BASE + timedelta(minutes=15, seconds=5))
        e = self.f["episodes"]
        self.assertEqual([x["end"] for x in e], ["recovered", "gap", "open"])
        self.assertEqual(
            e[0]["recovery"]["at"], (BASE + timedelta(minutes=6)).isoformat()
        )
        self.assertAlmostEqual(
            e[0]["five"]["price"] / e[0]["first"]["price"] - 1, -0.05
        )
        self.assertIsNone(e[1]["five"])
        self.assertEqual(e[2]["five"]["at"], (BASE + timedelta(minutes=14)).isoformat())
        self.assertEqual(len(list(fw.pending(self.book))), 5)
        self.assertEqual(self.book["funds"]["VTI"]["episodes"], [])
        fw.advance(self.book, SESSION[1])
        self.assertEqual(self.f["episodes"][-1]["end"], "gap")

    def test_late_duplicate_pre_receipt_and_bell_never_enter_timer(self):
        point(self.f, -1, 98, 0.4)
        point(self.f, 0, 99, 0.49, 60)
        point(self.f, 0, 100, 0.48, 59.9)
        point(self.f, 0, 88, 0.1, 59.95)
        point(self.f, 1, 90, 0.4, -1)
        point(self.f, 360, 90, 0.4)
        self.assertEqual([p["price"] for p in self.f["bars"]], [100])
        point(self.f, 359, 90, 0.3)
        fw.advance(self.book, SESSION[1])
        self.assertEqual(self.f["episodes"][-1]["end"], "bell")
        self.assertTrue(self.book["finished"])
        for key in ["receipt", "seen"]:
            self.f[key] = None
        point(self.f, 358, 99, 0.3)
        self.assertEqual(len(self.f["bars"]), 2)

    def test_zero_volume_trade_ticks_and_stale_bars_are_excluded(self):
        at = BASE
        fixed = type(
            "Clock",
            (datetime,),
            {"now": staticmethod(lambda _: BASE + timedelta(seconds=12))},
        )
        c = dict(
            meta=dict(
                regularMarketTime=int(at.timestamp() + 10),
                regularMarketPrice=1,
                symbol="SPY",
                currency="USD",
                exchangeTimezoneName="America/New_York",
                instrumentType="ETF",
                dataGranularity="1m",
            ),
            timestamp=[
                int(at.timestamp() - 120),
                int(at.timestamp() - 60),
                int(at.timestamp() + 10),
            ],
            indicators={"quote": [dict(close=[10, 11, 9], volume=[100, 0, 100])]},
        )
        basis = (10, lambda p: p * 0 + 0.49, BASE)
        with (
            patch.object(fw, "fetch_chart", return_value=(c, "a" * 64)),
            patch.object(fw, "datetime", fixed),
        ):
            self.assertIsNone(fw.live_bar("SPY", SESSION, basis))
            c["indicators"]["quote"][0]["volume"][1] = 100
            _, sample, score, _ = fw.live_bar("SPY", SESSION, basis)
            self.assertEqual(sample, (at, 11))
            self.assertAlmostEqual(score, 0.49)

    def test_retries_adopt_existing_issue_even_after_interrupted_delivery(self):
        point(self.f, 0, 100, 0.45)
        fw.advance(self.book, BASE + timedelta(seconds=7))
        key, title, _ = next(fw.pending(self.book))
        issued = {"number": 321, "created_at": "2026-12-10T15:00:06Z"}
        with (
            tempfile.TemporaryDirectory() as folder,
            patch.object(
                fw, "bot_issues", return_value=[dict(title=title, number=321)]
            ),
            patch.object(fw, "gh", return_value=json.dumps(issued)) as api,
            patch.object(fw, "publish_snapshot") as publish,
        ):
            root = Path(folder)
            fw.save(root, self.book)
            fw.deliver(root, self.book)
            fw.deliver(root, fw.load(root, DAY, CAL))
            self.assertEqual(api.call_count, 1)
            self.assertEqual(
                api.call_args.args[0:2], ("api", f"repos/{fw.REPO}/issues/321")
            )
            self.assertEqual(publish.call_count, 2)
            self.assertEqual(self.book["notices"][key]["sentAt"], issued["created_at"])

    def test_hosted_loop_publishes_before_notification_and_resumes_without_backfill(
        self,
    ):
        now = [BASE.replace(hour=20, minute=50, second=1)]
        clock = type(
            "Clock",
            (datetime,),
            {"now": staticmethod(lambda tz: now[0].astimezone(tz))},
        )

        def sleep(seconds):
            now[0] += timedelta(seconds=seconds)

        def chart(s, **options):
            end = now[0].replace(second=0, microsecond=0)
            close = 101 if s == "SPY" and end.minute >= 57 else 99
            volume = 0 if s == "VTI" and end.minute == 53 else 100
            return (
                dict(
                    meta=dict(
                        regularMarketTime=int(now[0].timestamp()),
                        regularMarketPrice=close,
                        symbol=s,
                        currency="USD",
                        exchangeTimezoneName="America/New_York",
                        instrumentType="ETF",
                        dataGranularity="1m",
                    ),
                    timestamp=[int((end - fw.MINUTE).timestamp())],
                    indicators={"quote": [dict(close=[close], volume=[volume])]},
                ),
                "a" * 64,
            )

        # Execute scheduled IO deterministically against the simulated clock.
        class TimedPool:
            def submit(self, fn, *args):
                f = Future()
                f.set_result(fn(*args))
                return f

        issue_titles = []
        published = {}

        def publish(name, data, old, _message):
            self.assertEqual(published.get(name), old)
            published[name] = data

        def send(*args, payload):
            title = payload["title"]
            saved = json.loads(published["minute-forward/" + DAY + ".json"])
            self.assertIn(title, [t for _, t, _ in fw.pending(saved)])
            self.assertNotIn(title, issue_titles)
            issue_titles.append(title)
            return json.dumps(
                dict(number=len(issue_titles), created_at=now[0].isoformat())
            )

        basis = (100, lambda x: (x >= 100) * 0.1 + 0.45, BASE)
        with (
            tempfile.TemporaryDirectory() as folder,
            patch.object(fw, "datetime", clock),
            patch.object(service, "datetime", clock),
            patch.object(service.time, "sleep", sleep),
            patch.object(
                service, "remote", side_effect=lambda name: published.get(name)
            ),
            patch.object(
                service,
                "publish",
                side_effect=lambda n, d, o, t, local: publish(n, d, o, t),
            ),
            patch.object(service, "ThreadPoolExecutor") as executor,
            patch.object(fw, "request_open"),
            patch.object(fw, "fetch_chart", side_effect=chart),
            patch.object(fw, "model_at_open", return_value=basis),
            patch.object(fw, "read_public", return_value={}),
            patch.object(fw, "publish_snapshot", side_effect=publish),
            patch.object(fw, "bot_issues", return_value=[]),
            patch.object(fw, "gh", side_effect=send),
        ):
            executor.return_value.__enter__.return_value = TimedPool()
            fw.run(Path(folder))
            book = fw.load(Path(folder), DAY, CAL)
            self.assertTrue(book["finished"])
            spy = book["funds"]["SPY"]["episodes"]
            vti = book["funds"]["VTI"]["episodes"]
            self.assertEqual(len(spy), 1)
            self.assertEqual(spy[0]["five"]["at"][11:16], "20:56")
            self.assertEqual(spy[0]["recovery"]["at"][11:16], "20:57")
            self.assertEqual([e["end"] for e in vti], ["gap", "bell"])
            self.assertEqual(vti[1]["five"]["at"][11:16], "20:59")
            self.assertEqual(len(book["notices"]), 5)
            fw.run(Path(folder))
            self.assertEqual(fw.load(Path(folder), DAY, CAL), book)
            self.assertEqual(len(issue_titles), 5)

    def test_closed_exchange_and_short_session(self):
        self.assertFalse(CAL.is_session("2026-12-25"))
        b = fw.initial("2026-11-27", CAL)
        self.assertEqual(
            datetime.fromisoformat(b["closeAt"]).astimezone(fw.NY).hour, 13
        )

    def test_matched_close_and_real_next_open_fill_blank_until_receipt(self):
        close = dict(
            marketAt="2026-12-10T21:00:00+00:00",
            recordedAt="2026-12-10T21:21:00+00:00",
            nextOpenAt="2026-12-11T14:30:00+00:00",
            targets=dict(model=0),
            probability=0.49,
        )
        op = dict(
            marketAt=close["nextOpenAt"],
            recordedAt="2026-12-11T14:52:00+00:00",
            price=100,
            orders={
                "model": dict(
                    side="sell",
                    shares=2,
                    heldShares=0,
                    fillPrice=99.98,
                    commission=2 * 99.98 * 0.0001,
                    slippage=0.04,
                )
            },
        )
        days = {
            DAY: dict(
                signal=dict(marketAt="2026-12-09T21:00:00+00:00"),
                open=dict(orders={"model": dict(heldShares=2)}),
            ),
            "2026-12-11": dict(signal=close, open=None),
        }
        ledger = dict(protocol=dict(slipBp=2, feeBp=1))
        with patch.object(checks, "fund_days", return_value=days):
            self.assertIsNone(checks.checks(ledger, "SPY")[DAY]["fill"])
            days["2026-12-11"]["open"] = op
            self.assertEqual(
                checks.checks(ledger, "SPY")[DAY]["fill"]["fillPrice"], 99.98
            )
            op["orders"]["model"]["slippage"] = 0
            with self.assertRaises(ValueError):
                checks.checks(ledger, "SPY")
            close["targets"] = None
            close["probability"] = None
            op["orders"]["model"] = dict(
                side=None,
                shares=0,
                heldShares=2,
                fillPrice=None,
                commission=0,
                slippage=0,
            )
            result = checks.checks(ledger, "SPY")[DAY]
            self.assertEqual(result["action"], "missed")
            self.assertIsNone(result["fill"]["side"])
            op["marketAt"] = "2026-12-14T14:30:00+00:00"
            with self.assertRaises(ValueError):
                checks.checks(ledger, "SPY")
