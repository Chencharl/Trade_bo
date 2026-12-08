import json
import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import etf_sampling as audit
import etf_intraday as live
import intraday_watch as watch

UTC = timezone.utc
START = datetime(2026, 12, 7, 14, 30, tzinfo=UTC)
END = START + timedelta(hours=6, minutes=30)
DAY = "2026-12-07"


def minute(n):
    return START + timedelta(minutes=n)


def iso(n):
    return live.iso(minute(n))


def poll(at, quote, price=98):
    return dict(at=iso(at), quoteAt=iso(quote), price=price)


class SamplingTest(unittest.TestCase):
    def test_exchange_schedule_slot_boundaries_and_stale_quotes(self):
        self.assertEqual(len(list(audit.scheduled(START, END))), 78)
        self.assertEqual(len(list(audit.scheduled(START, minute(210)))), 42)
        rows = audit.live_slots(
            [
                poll(1, 1),
                poll(2, 1),
                poll(6.9, 3),
                poll(7, 4),
                poll(8, 8),
                poll(211, 211),
            ],
            START,
            minute(210),
        )
        self.assertEqual([p["at"] for p in rows[iso(2)]], [iso(2), iso(6.9)])
        self.assertEqual([p["fresh"] for p in rows[iso(7)]], [False, True])
        self.assertEqual(
            audit.outstanding(rows, {}, minute(210), minute(17)), [iso(12)]
        )
        self.assertIn(iso(207), audit.outstanding(rows, {}, minute(210), minute(210)))

    def test_recovery_is_exact_dated_separate_and_idempotent(self):
        batches = [poll(8, 8), poll(15, 6)]
        end = minute(20)
        known = {iso(2): 91, iso(3): 90, iso(7): 95, iso(12): 97, iso(16): 89}
        fetch = Mock(return_value=(known, "a" * 64))
        with TemporaryDirectory() as folder:
            root = Path(folder)

            def publish(name, data, before, message):
                p = root / name
                self.assertEqual(before, p.read_bytes() if p.exists() else None)
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_bytes(data)

            with patch.object(audit, "publish_snapshot", side_effect=publish) as save:
                record, gaps, failed = audit.audit_day(
                    root,
                    "SPY",
                    START,
                    end,
                    batches,
                    minute(22),
                    fetch,
                    lambda: minute(23),
                )
                self.assertEqual(gaps, [iso(2), iso(12), iso(17)])
                self.assertEqual(set(record["recovered"]), {iso(2), iso(12)})
                self.assertEqual(
                    record["recovered"][iso(2)],
                    dict(price=91, receivedAt=iso(23), digest="a" * 64),
                )
                self.assertFalse(failed)
                self.assertEqual(len(batches), 2)
                self.assertFalse(
                    any(p.name.startswith("intraday") for p in root.rglob("*"))
                )
                record2, _, _ = audit.audit_day(
                    root,
                    "SPY",
                    START,
                    end,
                    batches,
                    minute(25),
                    fetch,
                    lambda: minute(25),
                )
                self.assertEqual(record, record2)
                self.assertEqual(save.call_count, 1)
                with self.assertRaisesRegex(ValueError, "regressed"):
                    audit.audit_day(root, "SPY", START, end, [], minute(26), fetch)
                fetch.side_effect = OSError("unavailable")
                _, _, failed = audit.audit_day(
                    root, "SPY", START, end, batches, minute(25), fetch
                )
                self.assertTrue(failed)

    def test_missing_alert_created_once_updates_closed_or_renamed_issue(self):
        r = dict(day=DAY, symbol="SPY", recovered={})
        known = []

        def github(*args, payload):
            if args[2] == "POST":
                self.assertEqual(payload["assignees"], ["Chencharl"])
                known.append(dict(title="renamed", body=payload["body"], number=42))
            else:
                self.assertEqual(args[2], "PATCH")
                self.assertTrue(args[3].endswith("/42"))
                known[0]["body"] = payload["body"]

        with patch.object(audit, "gh", side_effect=github) as gh:
            audit.notify(r, [], known)
            audit.notify(r, [iso(2)], known)
            audit.notify(r, [iso(2)], known)
            r["recovered"][iso(2)] = {}
            audit.notify(r, [iso(2), iso(7)], known)
            self.assertEqual(gh.call_count, 2)
            self.assertIn("1 of those windows", known[0]["body"])

    def test_verified_historical_minute_price_uses_bar_end_and_respects_the_exchange(
        self,
    ):
        meta = dict(
            symbol="SPY",
            currency="USD",
            exchangeTimezoneName="America/New_York",
            instrumentType="ETF",
            dataGranularity="1m",
        )
        chart = dict(
            meta=meta,
            timestamp=[int(minute(n).timestamp()) for n in [-1, 1, 2, 2.5, 4]],
            indicators={"quote": [{"close": [1, 90, None, 1, 100]}]},
        )

        def feed(*args):
            return json.dumps(dict(chart=dict(result=[chart]))).encode()

        with patch.object(audit, "get", side_effect=feed):
            bars, digest = audit.read_bars("SPY", START, minute(4))
            self.assertEqual(bars, {iso(2): 90})
            self.assertEqual(len(digest), 64)
            with self.assertRaises(ValueError):
                audit.read_bars("VTI", START, minute(4))

    def test_targeted_retry_expiry_and_transient_fetch(self):
        clock = type(
            "Clock", (datetime,), {"now": classmethod(lambda cls, tz: minute(9))}
        )
        with TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "open-spy.json").write_text(
                json.dumps(
                    dict(
                        symbol="SPY",
                        version="etf-observed-open-1",
                        modelHash=live.PROTOCOLS["SPY"]["modelHash"],
                        days={},
                    )
                )
            )
            (root / "ledger.json").write_text("{}")
            with (
                patch.object(live, "datetime", clock),
                patch.object(
                    live, "fetch_chart", side_effect=[OSError(), ({}, "a" * 64)]
                ) as fetch,
                patch.object(live, "prices", return_value=[(minute(9), 98, "trade")]),
                patch.object(live, "model_at_open", return_value=None),
                patch.object(live, "publish_snapshot"),
                patch.object(live, "sync_issues"),
                patch.object(live.time, "sleep") as sleep,
            ):
                live.run(root, "SPY", minute(2))
                fetch.assert_not_called()
                live.run(root, "SPY", minute(7))
                self.assertEqual(fetch.call_count, 2)
                sleep.assert_called_once_with(8)
                tape = json.loads((root / "intraday-spy.json").read_bytes())["days"][
                    DAY
                ]
                self.assertEqual(len(tape["batches"]), 1)
                self.assertEqual(tape["batches"][0]["at"], iso(9))

    def test_independent_watch_retries_each_slot_and_checks_shortened_close(self):
        def load(name):
            if name == "stress.json":
                return dict(
                    version="etf-stress-1",
                    asOf="2026-12-04",
                    days=[DAY, "2026-12-08"],
                    opens=[iso(0)],
                    closes=[iso(210)],
                )
            if "/spy/" in name:
                return dict(
                    version="etf-sampling-1",
                    symbol="SPY",
                    day=DAY,
                    polls={iso(2): [dict(fresh=True)]},
                )
            return None

        state, submit, notice = {}, Mock(), Mock()
        for n in [2, 3, 3.5, 5, 6, 8, 8.1, 210, 212, 228]:
            watch.watch(minute(n), state, load, submit, notice)
        self.assertEqual(
            [c.args[0] for c in submit.call_args_list],
            [minute(2), minute(2), minute(7), minute(207)],
        )
        notice.assert_called_once()
        for dt in ("2026-12-05T15:01:00+00:00", "2026-12-07T22:05:00+00:00"):
            fetch = Mock()
            watch.watch(datetime.fromisoformat(dt), {}, fetch, submit, notice)
            fetch.assert_not_called()
        holiday = dict(
            version="etf-stress-1",
            asOf="2026-12-23",
            days=["2026-12-24", "2026-12-28"],
            opens=[iso(0)],
            closes=[iso(210)],
        )
        fresh = Mock()
        watch.watch(
            datetime(2026, 12, 25, 15, tzinfo=UTC), {}, lambda _: holiday, fresh, notice
        )
        fresh.assert_not_called()

    def test_hosted_clock_dispatches_without_local_machine_and_stops_by_early_bell(
        self,
    ):
        now = [minute(207)]

        def clock():
            return now[0]

        def sleep(seconds):
            now[0] += timedelta(seconds=seconds)

        def load(file):
            if file == "stress.json":
                return dict(
                    version="etf-stress-1",
                    days=[DAY, "2026-12-08"],
                    asOf="2026-12-04",
                    opens=[iso(0)],
                    closes=[iso(210)],
                )
            return None

        submit = Mock()
        watch.cloud_clock(load, submit, clock, sleep)
        self.assertEqual(
            [c.args[0] for c in submit.call_args_list], [minute(207), minute(207)]
        )
        self.assertLess(now[0], minute(211))
        now[0] = minute(220)
        watch.cloud_clock(load, submit, clock, Mock(side_effect=AssertionError))
        self.assertEqual(submit.call_count, 2)

    def test_missing_index_cannot_certify_a_gap_and_legacy_summary_preserves_both_actual_polls(
        self,
    ):
        fake_now = type(
            "Clock", (datetime,), {"now": classmethod(lambda cls, tz: minute(22))}
        )
        with (
            TemporaryDirectory() as folder,
            patch.object(audit, "datetime", fake_now),
            patch.object(audit, "audit_day", return_value=({}, [], False)) as inspect,
        ):
            root = Path(folder)
            with self.assertRaises(FileNotFoundError):
                audit.run(root, "SPY")
            inspect.assert_not_called()
            book = dict(
                symbol="SPY",
                modelHash=live.PROTOCOLS["SPY"]["modelHash"],
                version="etf-intraday-1",
                days={
                    DAY: dict(
                        first=dict(observedAt=iso(3), latestAt=iso(2), latestPrice=98),
                        latest=dict(observedAt=iso(8), at=iso(7), price=100),
                    )
                },
            )
            (root / "intraday-spy.json").write_text(json.dumps(book))
            audit.run(root, "SPY")
            self.assertEqual(inspect.call_args.args[4], [poll(3, 2), poll(8, 7, 100)])
