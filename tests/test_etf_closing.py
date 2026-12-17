"""Paired receipt deadlines, publication races, and price-only recovery."""

import copy
import io
import json
import subprocess
import unittest
from contextlib import redirect_stdout
from datetime import datetime, timedelta
from unittest.mock import Mock, patch

from test_etf_service import (
    CAL,
    DAY,
    START,
    M,
    RECEIPT,
    sample,
    stamp,
    clock,
    service,
    fw,
)
import etf_closing as closing
import etf_minute_audit as audit

END = clock(390, 0)
SESSION = START, END


def chart(target, symbol="SPY", lag=0, volume=10, price=101):
    t = int(target.timestamp())
    return dict(
        meta=dict(
            symbol=symbol,
            regularMarketTime=t - lag,
            regularMarketPrice=109,
            currency="USD",
            exchangeTimezoneName="America/New_York",
            instrumentType="ETF",
            dataGranularity="1m",
        ),
        timestamp=[t - 60, t],
        indicators=dict(quote=[dict(close=[price, 109], volume=[volume, 0])]),
    ), "a" * 64


class CloseTests(unittest.TestCase):
    def test_exchange_relative_schedule_and_standby_shift(self):
        for end in (END, CAL.session_close("2026-12-24").to_pydatetime()):
            for role, expected in closing.SLOTS.items():
                self.assertEqual(closing.wake(end - 5 * M, end, role).second, 8)
                now = end - 5 * M + timedelta(seconds=54)
                for minute in range(4, -1, -1):
                    for second in expected:
                        now = closing.wake(now, end, role)
                        self.assertEqual(
                            now, end - minute * M + timedelta(seconds=second)
                        )
                self.assertEqual(closing.wake(now, end, role), end + M)
        self.assertEqual(service.shift_end(END - 249 * M, END, "backup"), END + M)
        self.assertLess(service.shift_end(START, END, "backup"), END - 10 * M)
        self.assertLess(
            closing.request(clock(390, 58), SESSION, "backup")["timeout"], 2
        )

    def test_successful_but_stale_response_retries_until_last_slot_only_once(self):
        now = [None]

        class Clock(datetime):
            @classmethod
            def now(cls, tz):
                return now[0]

        calls = []

        def feed(symbol, **options):
            calls.append(options)
            return chart(closing.floor(now[0]), lag=1 if now[0].second < 58 else 0)

        output = io.StringIO()
        with (
            patch.object(fw, "datetime", Clock),
            patch.object(fw, "fetch_chart", side_effect=feed),
            redirect_stdout(output),
        ):
            f = sample(388)["funds"]["SPY"]
            basis = (100, lambda v: v / 200, RECEIPT)
            for i in (389, 390):
                for sec in (*closing.SLOTS["backup"], 59):
                    now[0] = clock(i, sec)
                    fw.capture("SPY", DAY, f, SESSION, basis, "backup")
        self.assertEqual(len(calls), 18)
        self.assertEqual(
            {(x["host"], bool(x["window"])) for x in calls}, set(closing.ROUTES)
        )
        self.assertEqual(calls[0]["window"], (START, END - M))
        self.assertEqual(f["bars"][-1]["observedAt"], fw.iso(clock(389, 58)))
        self.assertEqual(f["bars"][-1]["score"], 0.505)
        self.assertEqual(f["priceOnly"][-1]["price"], 101)
        self.assertNotIn("score", f["priceOnly"][-1])
        self.assertEqual(output.getvalue().count("clock_behind"), 16)
        self.assertEqual(output.getvalue().count("accepted"), 2)

    def test_rejections_do_not_expose_request_details_or_use_last_trade(self):
        start = clock(389, 54)
        for data, received, status in (
            (chart(END - M, volume=0), start, "no_volume"),
            (chart(END - M, lag=-55), start, "clock_ahead"),
            (chart(END - M, symbol="VTI"), start, "ValueError"),
            (chart(END - M, price=None), start, "close_missing"),
            (chart(END - M), END, "deadline"),
            (chart(END - 3 * M, lag=-120), start, "row_missing"),
            (TimeoutError("private-test-string"), start, "TimeoutError"),
        ):
            with self.subTest(status=status), redirect_stdout(io.StringIO()) as out:
                fetch = Mock(side_effect=[data])
                self.assertIsNone(
                    closing.collect(
                        "SPY",
                        SESSION,
                        "primary",
                        start,
                        fetch,
                        fw.prices,
                        lambda: received,
                    )
                )
                self.assertNotIn("private-test-string", out.getvalue())
                self.assertEqual(
                    json.loads(out.getvalue().removeprefix("Close poll "))["status"],
                    status,
                )

    def test_complementary_writers_share_receipts_without_reopening_the_prefix(self):
        first = sample(390)
        second = copy.deepcopy(first)
        public = service.checkpoint(fw.initial(DAY, CAL), first, clock(385), "primary")
        first["funds"]["VTI"]["priceOnly"].pop()
        second["funds"]["SPY"]["bars"].pop()
        second["funds"]["SPY"]["bars"][0]["price"] = 999
        draft = service.checkpoint(public, first, clock(391, 0), "primary", True)
        self.assertEqual(draft["sealedThrough"], stamp(385))
        self.assertFalse(draft["finished"])
        self.assertEqual(draft["funds"], public["funds"])
        final = service.checkpoint(draft, second, clock(391, 3), "backup", True)
        self.assertTrue(final["finished"])
        self.assertNotIn("closingOffer", final)
        self.assertEqual(final["funds"], sample(390)["funds"])
        fw.check_progress(final, clock(391, 3), START, final=True)
        bad = copy.deepcopy(draft)
        bad["closingOffer"]["funds"]["SPY"]["priceOnly"][-1]["observedAt"] = stamp(391)
        with self.assertRaises(ValueError):
            service.checkpoint(bad, second, clock(391, 3), "backup", True)

    def test_no_silent_green_on_1559_gap_or_price_only(self):
        for price_only in (True, False):
            direct = sample(390)
            f = direct["funds"]["SPY"]
            bar = f["bars"].pop()
            if price_only:
                bar.pop("score")
                f["priceOnly"].insert(-1, bar)
            public = service.checkpoint(
                fw.initial(DAY, CAL), direct, clock(385), "primary"
            )
            self.assertIs(
                service.checkpoint(public, direct, clock(390, 55), "backup"), public
            )
            draft = service.checkpoint(public, direct, clock(391, 1), "primary", True)
            self.assertIn("closingOffer", draft)
            full = service.checkpoint(draft, sample(390), clock(391, 2), "backup", True)
            self.assertEqual(full["funds"]["SPY"]["bars"][-1]["at"], stamp(389))
            sealed = service.checkpoint(draft, direct, clock(391, 15), "primary", True)
            with self.assertRaisesRegex(RuntimeError, "SPY.*15:59"):
                fw.check_progress(sealed, clock(391, 16), START, final=True)
            self.assertIs(
                service.checkpoint(sealed, sample(390), clock(392), "backup", True),
                sealed,
            )

    def test_last_put_race_adopts_winner_or_fails_after_bounded_retries(self):
        direct = sample(390)
        public = service.checkpoint(fw.initial(DAY, CAL), direct, clock(385), "primary")
        winner = service.checkpoint(public, direct, clock(390, 41), "backup", True)
        publisher = service.Publisher(None, "primary", Mock())
        conflict = subprocess.CalledProcessError(
            1, ["api"], stderr="private details (HTTP 409)"
        )
        self.assertEqual(service.failure_reason(conflict), "HTTP 409")
        with (
            patch.object(
                service, "remote", side_effect=[json.dumps(public), json.dumps(winner)]
            ) as read,
            patch.object(service, "publish", side_effect=conflict) as write,
            patch.object(service.time, "sleep") as sleep,
        ):
            service.finish(publisher, direct, clock(391, 0))
            self.assertEqual(publisher.last, winner)
            self.assertEqual(
                (read.call_count, write.call_count, sleep.call_count), (2, 1, 1)
            )
        with (
            patch.object(service, "remote", side_effect=TimeoutError) as read,
            patch.object(service.time, "sleep"),
        ):
            with self.assertRaisesRegex(RuntimeError, "final ETF checkpoint"):
                service.finish(publisher, direct, clock(391, 0))
            self.assertEqual(read.call_count, 4)

    def test_bell_replay_is_separate_and_immutable(self):
        b = sample(390)
        f = b["funds"]["SPY"]
        f["bars"].pop()
        f["priceOnly"].pop()
        original = copy.deepcopy(b)
        feed = Mock(return_value=({stamp(389): 48.0, stamp(390): 47.0}, "d" * 64))

        def read(previous):
            return audit.audit_fund(
                b, "SPY", {}, clock(392), previous, feed, lambda: clock(393)
            )

        with patch.object(
            audit, "model_at_open", return_value=(100, lambda x: x / 100, RECEIPT)
        ):
            r, err = read({})
            self.assertIsNone(err)
            self.assertEqual(r["timely"], 368)
            self.assertEqual(list(r["recovered"]), [stamp(389)])
            self.assertEqual(r["bellReplay"]["price"], 47)
            self.assertNotIn("score", r["bellReplay"])
            self.assertEqual(read(r), (r, None))
            self.assertEqual(feed.call_count, 1)
            with self.assertRaises(ValueError):
                read({**r, "bellReplay": {**r["bellReplay"], "score": 0.47}})
        self.assertEqual(b, original)
        self.assertEqual(list(fw.pending(b)), [])


if __name__ == "__main__":
    unittest.main()
