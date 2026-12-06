import copy
import json
import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import numpy as np
from exchange_calendars import get_calendar

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import etf_intraday as intraday
import test_spy_forward_open_monitor as fixture

UTC = timezone.utc
DAY = "2026-12-07"
START = datetime(2026, 12, 7, 14, 30, tzinfo=UTC)
END = START + timedelta(hours=6, minutes=30)
SESSION = START, END
DIGEST = "a" * 64


def minute(n):
    return START + timedelta(minutes=n)


def observations(prices, when, previous=None, basis=True):
    return intraday.observe(
        previous,
        [(minute(i), p, "trade") for i, p in prices],
        SESSION,
        minute(when),
        (100, lambda p: np.clip(0.5 + (p - 95) / 100, 0, 1)) if basis else None,
        DIGEST,
    )


class IntradayTest(unittest.TestCase):
    def test_filter_complete_minutes_and_keep_boundary_trade(self):
        meta = dict(
            symbol="SPY",
            currency="USD",
            exchangeTimezoneName="America/New_York",
            instrumentType="ETF",
            dataGranularity="1m",
            regularMarketTime=int(minute(3).timestamp()),
            regularMarketPrice=101,
        )
        chart = dict(
            meta=meta,
            timestamp=[int(minute(i).timestamp()) for i in [-1, 0, 1, 2, 3]],
            indicators={"quote": [{"close": [0.01, 100, None, 94, 20]}]},
        )
        got = intraday.prices(chart, "SPY", SESSION, minute(4))
        self.assertEqual(
            got,
            [
                (minute(1), 100, "minute"),
                (minute(3), 94, "minute"),
                (minute(3), 101, "trade"),
            ],
        )
        with self.assertRaises(ValueError):
            intraday.prices(chart, "VTI", SESSION, minute(4))
        for t in (-1, 5):
            meta["regularMarketTime"] = int(minute(t).timestamp())
            with self.assertRaises(ValueError):
                intraday.prices(chart, "SPY", SESSION, minute(4))

    def test_market_calendar(self):
        cal = get_calendar("XNYS", start="2026-11-01", end="2027-04-01")
        for dt in [
            "2026-12-05T15:00",
            "2026-12-07T14:29",
            "2026-12-07T21:00",
            "2026-12-24T18:00",
            "2026-12-25T15:00",
        ]:
            self.assertIsNone(
                intraday.live_session(
                    cal, datetime.fromisoformat(dt).replace(tzinfo=UTC)
                )
            )
        self.assertEqual(intraday.live_session(cal, START), SESSION)
        self.assertEqual(
            intraday.live_session(cal, datetime(2027, 3, 15, 13, 30, tzinfo=UTC))[
                0
            ].hour,
            13,
        )

    def test_equality_recovery_repeated_crossings_and_missing_open(self):
        samples = [(1, 95), (2, 94), (3, 99)]
        pending = observations(samples, 4, basis=False)
        self.assertIsNone(pending["latest"]["score"])
        self.assertIsNone(pending["scannedThrough"])
        row = observations(samples, 5, pending)
        self.assertEqual(row["first"]["at"], intraday.iso(minute(2)))
        self.assertAlmostEqual(row["first"]["score"], 0.49)
        self.assertAlmostEqual(row["first"]["latestScore"], 0.54)
        self.assertEqual(row["first"]["observedAt"], intraday.iso(minute(5)))
        self.assertEqual(row["threshold"]["firstBelow"]["price"], 94.99)
        later = observations([(6, 90), (7, 101), (8, 94)], 9, row)
        self.assertEqual(row["first"], later["first"])
        self.assertEqual(later["threshold"]["firstBelow"]["move"], 0)
        self.assertEqual(observations(samples, 10, later), later)
        self.assertIsNone(observations([(1, 95)], 1)["first"])

    def test_stale_quotes_mark_price_but_do_not_alert_or_advance(self):
        stale = observations([(1, 90)], 22)
        self.assertIsNone(stale["first"])
        self.assertIsNone(stale["scannedThrough"])
        fresh = observations([(1, 90), (23, 98)], 24, stale)
        self.assertEqual(fresh["first"]["at"], intraday.iso(minute(1)))
        with self.assertRaises(ValueError):
            observations([(389, 91)], 390)

    def test_dividends_close_score_and_no_lookahead(self):
        fixture.RecordedOpenTest.setUpClass()
        for s in intraday.PROTOCOLS:
            book = copy.deepcopy(fixture.RecordedOpenTest.books[s, DAY, "close"])
            close = book["events"][-1]
            self.assertEqual(close["phase"], "close")
            px = close["level"] * book["protocol"]["baseClose"] / 100
            op, score = intraday.model_at_open(book, s, DAY)
            self.assertGreater(op, px)
            self.assertAlmostEqual(
                float(score(np.array([px]))[0]),
                close["signal"]["probability"],
                places=7,
            )
            close["level"] *= 0.75
            close["signal"] = None
            self.assertEqual(
                float(intraday.model_at_open(book, s, DAY)[1](np.array([px]))[0]),
                float(score(np.array([px]))[0]),
            )
            self.assertIsNone(intraday.model_at_open(book, s, "2026-12-08"))

    def test_publication_precedes_alert_delivery_and_off_hours_never_fetch(self):
        day = {DAY: observations([(1, 93)], 2)}
        with TemporaryDirectory() as folder:
            path = Path(folder)
            (path / "open-spy.json").write_text(
                json.dumps(
                    dict(
                        symbol="SPY",
                        version="etf-observed-open-1",
                        modelHash=intraday.PROTOCOLS["SPY"]["modelHash"],
                        days={},
                    )
                )
            )
            (path / "ledger.json").write_text("{}")
            clock = type(
                "Clock",
                (datetime,),
                {
                    "now": classmethod(lambda cls, tz: minute(3)),
                },
            )
            with (
                patch.object(intraday, "datetime", clock),
                patch.object(
                    intraday, "fetch_chart", return_value=({}, DIGEST)
                ) as fetch,
                patch.object(intraday, "prices", return_value=[]),
                patch.object(intraday, "model_at_open", return_value=None),
                patch.object(intraday, "observe", return_value=day[DAY]),
                patch.object(
                    intraday,
                    "publish_snapshot",
                    side_effect=RuntimeError("write failed"),
                ) as publish,
                patch.object(intraday, "sync_issues") as sync,
            ):
                with self.assertRaisesRegex(RuntimeError, "write failed"):
                    intraday.run(path, "SPY")
                sync.assert_not_called()
                publish.side_effect = None
                intraday.run(path, "SPY")
                sync.assert_called_once()
                archive = publish.call_args.args[1]
                self.assertEqual(json.loads(archive)["days"], day)
                (path / "intraday-spy.json").write_bytes(archive)
                with patch.object(intraday, "live_session", return_value=None):
                    intraday.run(path, "SPY")
                self.assertEqual(fetch.call_count, 2)
                self.assertEqual(publish.call_count, 2)
                self.assertEqual(sync.call_count, 2)

    def test_reconcile_and_retry_one_issue_even_when_renamed(self):
        known = []

        def github(*args, payload):
            if "POST" in args:
                self.assertEqual(payload["assignees"], ["Chencharl"])
                self.assertIn("09:32 EST", payload["body"])
                known.append(
                    dict(
                        number=7,
                        title="My renamed and closed issue",
                        body=payload["body"],
                    )
                )
            else:
                self.assertIn("PATCH", args)
                self.assertIn("/7", args[3])
                known[0]["body"] = payload["body"]

        row = observations([(1, 98), (2, 93)], 3)
        book = dict(symbol="SPY", modelHash="hash", days={DAY: row})
        with (
            patch.object(intraday, "gh", side_effect=github) as gh,
            patch.object(intraday, "bot_issues", return_value=known),
        ):
            intraday.sync_issues(book)
            intraday.sync_issues(book)
            self.assertEqual(gh.call_count, 1)
            for action, score, message in [
                ("sell", 0.49, "Confirmed."),
                ("hold", 0.51, "Not confirmed."),
                ("cash", 0.49, "already in cash"),
                ("buy", 0.51, "purchase"),
                ("missed", None, "unavailable"),
            ]:
                closing = dict(
                    actual=score,
                    action=action,
                    agrees=True if score is not None else None,
                    recordedAt=intraday.iso(END + timedelta(minutes=25)),
                )
                tmp = copy.deepcopy(book)
                monitor = dict(
                    symbol="SPY",
                    modelHash="hash",
                    version="etf-observed-open-1",
                    days={
                        DAY: dict(
                            openAt=row["openAt"],
                            closeAt=row["closeAt"],
                            closing=closing,
                        )
                    },
                )
                intraday.reconcile(tmp, monitor)
                self.assertEqual(tmp["days"][DAY]["closing"], closing)
                self.assertIn(message, intraday.outcome(closing))
                if action == "sell":
                    intraday.sync_issues(tmp)
                    intraday.sync_issues(tmp)
            self.assertEqual(gh.call_count, 2)
            self.assertIn("Confirmed.", known[0]["body"])
