"""Generated quotes only. No provider, credentials, broker or production database."""

import json
import math
import sys
import unittest
from datetime import date, datetime, timedelta
from functools import partial
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import option_chain as oc
import option_plans as op
import option_server as server

NOW = datetime.fromisoformat("2026-12-18T14:35:15+00:00")
CLOSE = datetime.fromisoformat("2026-12-17T21:00:00+00:00")
EXP = "2027-01-29"


def record(strike=100, symbol="IWM", day=EXP, side="put", time=NOW, **changes):
    item = {
        "contractSymbol": f"{symbol}{date.fromisoformat(day):%y%m%d}{side[0].upper()}{strike * 1000:08d}",
        "contractSize": "REGULAR",
        "strike": strike,
        "currency": "USD",
        "bid": 2.49,
        "ask": 2.51,
        "volume": 10,
        "openInterest": 100,
        "lastTradeDate": time,
        "impliedVolatility": 0.20,
    }
    return {**item, **changes}


def source(symbol="IWM", side="put", time=NOW, price=100, options=(EXP,), custom=None):
    def load(day):
        frame = SimpleNamespace(
            to_dict=lambda _: (
                custom
                if custom is not None
                else [
                    record(k, symbol, day, side, time, ask=2.51 if k == 100 else 2.55)
                    for k in (99, 100, 101)
                ]
            )
        )
        return SimpleNamespace(
            underlying={
                "symbol": symbol,
                "currency": "USD",
                "quoteType": "ETF",
                "regularMarketTime": int(time.timestamp()),
                "regularMarketPrice": price,
            },
            **{side + "s": frame},
        )

    return SimpleNamespace(options=options, option_chain=load)


class ChainTests(unittest.TestCase):
    def setUp(self):
        self.db = server.Desk(":memory:")
        self.addCleanup(self.db.db.close)
        self.c = op.timing(NOW)
        self.bar = {
            "at": self.c["due"].isoformat(),
            "received": NOW.isoformat(),
            "price": 100,
        }

    def run_scan(self, ticker, side="put"):
        return oc.scan(
            "IWM", side, self.c, self.bar, provider=lambda _: ticker, clock=lambda: NOW
        )

    def seed(self, symbol="IWM"):
        plans = {s: {"side": None} for s in op.SYMBOLS}
        plans[symbol] = {
            "side": "put",
            "levels": {"put": {"limit": 99, "trigger": 100, "stop": 102, "target": 96}},
        }
        with self.db.db:
            self.db.put(op.VERSION + ":" + self.c["day"], plans)
        self.db.prices[symbol] = self.bar

    def test_estimates_against_finite_differences_of_european_value(self):
        def cdf(x):
            return (1 + math.erf(x / math.sqrt(2))) / 2

        for side in ("call", "put"):

            def value(s, t, side=side):
                w = 0.25 * math.sqrt(t)
                z = (math.log(s / 100) + w**2 / 2) / w
                return s * cdf(z) - 100 * cdf(z - w) + (100 - s if side == "put" else 0)

            dx = 1e-5
            d, theta = oc.sensitivity(102, 100, 0.125, 0.25, side)
            self.assertAlmostEqual(
                d, (value(102 + dx, 0.125) - value(102 - dx, 0.125)) / (2 * dx), 7
            )
            self.assertAlmostEqual(
                theta,
                (value(102, 0.125 - dx) - value(102, 0.125 + dx)) / (2 * dx * 365),
                8,
            )

    def test_reject_misidentified_adjusted_missing_invalid_or_future_fields(self):
        for changes in [
            {"contractSize": "MINI"},
            {"currency": "EUR"},
            {"contractSymbol": "XLE270129P00100000"},
            {"bid": 0},
            {"ask": 1},
            {"strike": 101},
            {"impliedVolatility": math.nan},
            {"lastTradeDate": NOW + timedelta(seconds=1)},
        ]:
            self.assertIsNone(
                oc.parse(
                    {**record(), **changes},
                    "IWM",
                    "put",
                    date.fromisoformat(EXP),
                    100,
                    NOW,
                    NOW,
                    True,
                )
            )
        with self.assertRaises(ValueError):
            oc.scan("BAD", "put", self.c, self.bar)

    def test_liquidity_delta_decay_and_same_expiry_iv(self):
        for bad, reason in [
            ({"ask": 3.0}, "spread"),
            ({"volume": math.nan}, "volume"),
            ({"openInterest": 99}, "oi"),
            ({"lastTradeDate": None}, "trade"),
            ({"lastTradeDate": NOW - timedelta(minutes=21)}, "trade"),
            ({"impliedVolatility": 0.26}, "iv"),
            ({"bid": 0.25, "ask": 0.26}, "theta"),
            ({"strike": 96}, "delta"),
        ]:
            rows = oc.evaluate(
                "IWM",
                "put",
                date.fromisoformat(self.c["day"]),
                date.fromisoformat(EXP),
                NOW,
                100,
                [record(99), record(101), record(**bad)],
                NOW,
                True,
            )
            self.assertIn(reason, rows[2]["issues"])
            self.assertEqual(rows[2]["ivMedian"], 0.2)
        self.assertEqual(
            self.run_scan(source(custom=[record(), record(101)]))["reason"], "filtered"
        )
        self.assertEqual(
            self.run_scan(source(custom=[record(), record()]))["reason"], "unavailable"
        )

    def test_expiries_and_ranking_are_deterministic_and_never_include_rejections(self):
        for side in ("call", "put"):
            r = self.run_scan(
                source(
                    side=side, options=("2027-01-15", EXP, "2027-01-22", "2027-02-19")
                ),
                side,
            )
            self.assertEqual(r["expiries"], ["2027-01-22", EXP])
            self.assertEqual(r["eligible"], 6)
            self.assertEqual(r["rows"][0]["strike"], 100)
            self.assertEqual(r["rows"][0]["expiry"], EXP)
            self.assertTrue(all(not x["issues"] for x in r["rows"]))
            self.assertEqual(r["rows"][0]["delta"] > 0, side == "call")
            self.assertEqual(r["rows"][0]["dte"], 42)
            json.dumps(r, allow_nan=False)
        good = self.run_scan(
            source(
                custom=[record(), record(101, openInterest=None), record(99, volume=2)]
            )
        )
        self.assertEqual([x["strike"] for x in good["rows"]], [100])
        self.assertEqual(
            self.run_scan(source(options=("2027-01-15",)))["reason"], "noExpiry"
        )

    def test_identification_missing_expiry_and_stale_clock_fail_closed(self):
        for feed, reason in [
            (source(symbol="XLE"), "instrument"),
            (source(time=CLOSE), "stale"),
            (source(price=101), "stale"),
            (source(time=NOW + timedelta(seconds=1)), "stale"),
            (source(custom=[]), "incomplete"),
            (source(options=()), "unavailable"),
        ]:
            result = self.run_scan(feed)
            self.assertEqual(result["reason"], reason)
            self.assertFalse(result["rows"])
        f = source(options=("2027-01-22", EXP))
        f.option_chain = Mock(
            side_effect=[
                f.option_chain("2027-01-22"),
                RuntimeError("private diagnostic"),
            ]
        )
        result = self.run_scan(f)
        self.assertEqual(result["reason"], "incomplete")
        self.assertFalse(result["rows"])
        self.assertNotIn("private diagnostic", json.dumps(result))
        self.bar["received"] = (self.c["due"] + op.FRESH).isoformat()
        self.assertEqual(self.run_scan(source())["reason"], "stale")

    def test_live_trigger_refetches_after_preview_deduplicates_and_expires(self):
        self.seed()
        preview = CLOSE + timedelta(hours=1)

        def row(t):
            return next(x for x in self.db.snapshot(t)["funds"] if x["symbol"] == "IWM")

        self.db.chain_step(
            lambda: preview, partial(oc.scan, provider=lambda _: source(time=CLOSE))
        )
        self.assertEqual(row(preview)["chain"]["mode"], "preview")
        self.assertIsNone(row(NOW)["chain"])
        self.assertFalse(self.db.snapshot(preview, [])["inbox"])
        self.db.chain_step(lambda: NOW, partial(oc.scan, provider=lambda _: source()))
        self.assertEqual(row(NOW)["chain"]["mode"], "trigger")
        self.assertEqual(row(NOW)["chain"]["barAt"], self.bar["at"])
        events = []
        for _ in range(2):
            self.db.snapshot(NOW, events)
        self.assertEqual([e["code"] for e in events], ["review", "chain"])
        self.assertEqual(events[-1]["contract"]["occ"], "IWM270129P00100000")
        self.assertNotIn("bid", json.dumps(events))
        self.assertIsNone(row(NOW + oc.LIFETIME)["chain"])
        self.assertIsNone(row(NOW + op.FIVE)["chain"])
        self.assertTrue(self.db.snapshot(NOW)["reviewAt"].endswith("17:30:00+00:00"))

    def test_moved_market_no_chase_muted_and_saved_exit(self):
        self.seed()
        self.db.chain_step(
            lambda: NOW, partial(oc.scan, provider=lambda _: source(price=100.1))
        )
        self.assertEqual(self.db.chains["IWM"]["reason"], "moved")
        self.assertEqual(self.db.chains["IWM"]["rows"], [])
        scanner = Mock(side_effect=AssertionError("unexpected fetch"))
        self.db.prices["IWM"] = dict(self.bar, price=98)
        self.db.chain_step(lambda: NOW, scanner)
        self.db.prices["IWM"] = self.bar
        self.db.configure({"symbol": "IWM", "muted": True}, NOW)
        self.db.chain_step(lambda: NOW, scanner)
        self.db.configure({"symbol": "IWM", "muted": False}, NOW)
        self.db.configure(
            {
                "watch": {
                    "symbol": "IWM",
                    "side": "put",
                    "day": self.c["day"],
                    "expiry": EXP,
                    "strike": 100,
                    "stop": 101,
                    "target": 95,
                }
            },
            NOW,
        )
        self.db.chain_step(lambda: NOW, scanner)
        self.assertFalse(scanner.called)
        self.assertFalse(self.db.snapshot(NOW, [])["inbox"])

    def test_three_etfs_have_distinct_alerts_and_recover_after_an_outage(self):
        symbols = ("XLE", "XLF", "IWM")
        self.seed()
        key = op.VERSION + ":" + self.c["day"]
        plans = self.db.get(key, {})
        for s in symbols:
            plans[s] = plans["IWM"]
            self.db.prices[s] = self.bar
        self.db.put(key, plans)

        def provider(s):
            if s == "XLE":
                return source(s, custom=[record(k, s, ask=3.2) for k in (99, 100, 101)])
            if s == "XLF":
                return source(s, options=())
            return source(s)

        self.db.chain_step(lambda: NOW, partial(oc.scan, provider=provider))
        events = []
        self.db.snapshot(NOW, events)
        results = {e["symbol"]: e for e in events if e["code"] == "chain"}
        self.assertEqual(results["XLE"]["reason"], "filtered")
        self.assertEqual(results["XLF"]["reason"], "unavailable")
        self.assertEqual(results["IWM"]["contract"]["strike"], 100)
        later = NOW + timedelta(seconds=41)
        self.db.chain_step(
            lambda: later, partial(oc.scan, provider=lambda s: source(s, time=later))
        )
        second = []
        self.db.snapshot(later, second)
        self.assertEqual([e["contract"]["occ"] for e in second], ["XLF270129P00100000"])

    def test_late_chain_cannot_leak_to_next_bar_or_delay_quotes(self):
        self.seed()
        now = [NOW]

        def interrupted(symbol):
            # Other thread can still read the board, and the next interval has no bar.
            from concurrent.futures import ThreadPoolExecutor

            with ThreadPoolExecutor(max_workers=1) as pool:
                data = pool.submit(self.db.snapshot, NOW).result(timeout=2)
            self.assertIsNone(data["funds"][3]["chain"])
            now[0] += op.FIVE
            return source(symbol)

        self.db.chain_step(lambda: now[0], partial(oc.scan, provider=interrupted))
        self.assertNotIn("IWM", self.db.chains)
        self.assertFalse(self.db.snapshot(now[0], [])["inbox"])

    def test_previous_close_must_match_last_session_and_stale_or_thin_rejects_have_no_pick(
        self,
    ):
        t = CLOSE + timedelta(hours=2)
        for origin in (CLOSE - timedelta(seconds=1), CLOSE - timedelta(days=1)):
            result = oc.scan(
                "IWM",
                "put",
                op.timing(t),
                clock=lambda: t,
                provider=lambda _, origin=origin: source(time=origin),
            )
            self.assertEqual(result["reason"], "stale")
        result = self.run_scan(
            source(
                custom=[record(99, ask=3.3), record(100, ask=3.1), record(101, ask=3.2)]
            )
        )
        self.assertEqual(result["eligible"], 0)
        self.assertEqual(result["rows"][0]["strike"], 100)
        self.assertEqual(result["rows"][0]["issues"], ["spread"])
