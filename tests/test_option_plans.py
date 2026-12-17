import json
import sys
import threading
import unittest
from datetime import datetime
from http.client import HTTPConnection
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import option_plans as op
import option_server as server


def at(time="09:35:10", day="2026-12-18"):
    return (
        datetime.fromisoformat(day + "T" + time)
        .replace(tzinfo=op.ET)
        .astimezone(op.UTC)
    )


def fake(days, sign=1):
    return [
        [day, 100 + i * sign, 101 + i * sign, 99 + i * sign, 100 + i * sign]
        for i, day in enumerate(days)
    ]


def meta(res="5m"):
    return dict(
        symbol="SPY",
        currency="USD",
        instrumentType="ETF",
        dataGranularity=res,
        exchangeTimezoneName="America/New_York",
        regularMarketTime=int(at().timestamp()),
    )


def chart(series, res):
    return dict(
        meta=meta(res),
        timestamp=[int(at("09:30:00", r[0]).timestamp()) for r in series],
        indicators={
            "quote": [
                {
                    **{
                        k: [r[i + 1] for r in series]
                        for i, k in enumerate(["open", "high", "low", "close"])
                    },
                    "volume": [10] * len(series),
                }
            ]
        },
    )


def watch(c, side="call"):
    return dict(
        day=c["day"],
        symbol="SPY",
        side=side,
        expiry="2027-01-29",
        strike=150,
        stop=148 if side == "call" else 152,
        target=154 if side == "call" else 146,
    )


class OptionPlans(unittest.TestCase):
    def setUp(self):
        self.t = at()
        self.c = op.timing(self.t)
        self.db = server.Desk(":memory:")
        self.addCleanup(self.db.db.close)

    def test_dates_dst_early_close_and_weekend(self):
        self.assertEqual(len(self.c["days"]), 50)
        self.assertEqual(self.c["days"][-1], "2026-12-17")
        self.assertEqual(self.c["horizon"][-1], "2026-12-24")
        self.assertEqual(op.timing(at("13:04:00", "2026-12-24"))["phase"], "settling")
        self.assertEqual(op.timing(at("13:31:00", "2026-12-24"))["day"], "2026-12-28")
        for d in ("2026-12-25", "2026-12-26", "2026-12-27"):
            self.assertEqual(op.timing(at(day=d))["day"], "2026-12-28")
        self.assertEqual(op.timing(at(day="2026-07-08"))["start"].hour, 13)
        self.assertIsNone(op.timing(at("09:34:59"))["due"])

    def test_closed_daily_bars_only_and_split_quarantine(self):
        seq = fake(self.c["days"])
        feed = chart(seq + [["2026-12-18", 30, 50, 10, 30]], "1d")
        self.assertEqual(op.daily_rows(feed, "SPY", self.c["days"]), seq)
        late = chart(seq, "1d")
        late["meta"]["regularMarketTime"] = int(
            at("15:59:59", self.c["days"][-1]).timestamp()
        )
        with self.assertRaisesRegex(ValueError, "unfinished"):
            op.daily_rows(late, "SPY", self.c["days"])
        feed["indicators"]["quote"][0]["close"][-1] = 100000
        self.assertEqual(op.daily_rows(feed, "SPY", self.c["days"]), seq)
        with self.assertRaises(ValueError):
            op.daily_rows(chart(seq[:-1], "1d"), "SPY", self.c["days"])
        feed["events"] = {"splits": {"x": {"date": feed["timestamp"][10]}}}
        with self.assertRaises(ValueError):
            op.daily_rows(feed, "SPY", self.c["days"])

    def test_range_and_symmetric_entry_boundaries(self):
        bullish = op.plan(fake(self.c["days"]))
        self.assertEqual(
            [bullish[k] for k in ("ma20", "ma50", "atr")], [139.5, 124.5, 2]
        )
        self.assertEqual(
            bullish["levels"]["call"],
            dict(trigger=150.01, limit=151.01, stop=148.01, target=154.01),
        )
        self.assertEqual(
            [op.entry(bullish, x) for x in (None, 150, 150.01, 151.01, 151.02)],
            ["waiting", "watch", "review", "review", "chase"],
        )
        bearish = op.plan(fake(self.c["days"], -1))
        self.assertEqual(
            [op.entry(bearish, x) for x in (50, 49.99, 48.99, 48.98)],
            ["watch", "review", "review", "chase"],
        )
        self.assertEqual(op.entry(op.plan(fake(self.c["days"], 0)), 102), "neutral")

    def test_no_partial_late_stale_or_zero_volume_bar(self):
        feed = chart(fake(["2026-12-18"]), "5m")
        feed["timestamp"].append(int(self.c["due"].timestamp()))
        for values in feed["indicators"]["quote"][0].values():
            values.append(999)
        self.assertEqual(op.live_price(feed, "SPY", self.c, self.t)["price"], 100)
        with self.assertRaises(ValueError):
            op.live_price(feed, "SPY", self.c, self.c["due"] + op.FRESH)
        with self.assertRaises(ValueError):
            op.live_price(feed, "VTI", self.c, self.t)
        feed["indicators"]["quote"][0]["volume"][0] = 0
        with self.assertRaises(ValueError):
            op.live_price(feed, "SPY", self.c, self.t)
        feed["meta"]["regularMarketTime"] -= 60
        with self.assertRaises(ValueError):
            op.live_price(feed, "SPY", self.c, self.t)

    def test_exit_levels_direction_and_calendar(self):
        for side, d in [("call", 1), ("put", -1)]:
            w = op.validate_watch(watch(self.c, side), self.c, at("09:34:00"))
            q = dict(at=self.c["due"].isoformat(), price=150 - 2 * d)
            self.assertEqual(op.exit_review(w, self.c, self.t, q), "stop")
            self.assertEqual(
                op.exit_review(w, self.c, self.t, {**q, "price": 150 + 4 * d}), "target"
            )
            self.assertIsNone(
                op.exit_review(
                    w, self.c, self.t, {**q, "at": at("09:30:00").isoformat()}
                )
            )
            self.assertEqual(
                op.exit_review(w, self.c, at("12:30:00", "2026-12-24"), None), "time"
            )
            self.assertEqual(
                op.exit_review(w, self.c, at(day="2027-01-15"), None), "expiry"
            )
            self.assertEqual(
                op.exit_review(w, self.c, at(day="2027-01-30"), None), "expired"
            )

    def test_invalid_preferences_cannot_submit_trades(self):
        for change in (
            {"symbol": "FAKE"},
            {"side": "sell"},
            {"expiry": "2026-12-25"},
            {"stop": 155},
            {"day": "2026-12-16"},
            {"target": float("nan")},
            {"strike": True},
            {"shares": 10},
        ):
            with self.assertRaises(ValueError):
                self.db.configure({"watch": {**watch(self.c), **change}}, self.t)

    def test_saved_exit_supersedes_entry_and_survives_closed_browser(self):
        saved = watch(self.c)
        self.db.configure({"watch": saved}, at("09:34:00"))

        def read(symbols, daily, clock, attempt):
            if daily:
                return {s: fake(clock["days"], 0 if s != "SPY" else 1) for s in symbols}
            return {
                s: dict(
                    price=147, at=clock["due"].isoformat(), received=self.t.isoformat()
                )
                for s in symbols
            }

        with (
            patch.object(server, "desktop", return_value=True) as send,
            patch.object(server.sys, "platform", "darwin"),
        ):
            self.db.configure({"desktop": True}, self.t)
            for _ in range(3):
                self.db.refresh(self.t, read, lambda: self.t)
            send.assert_called_once()
            self.assertEqual(send.call_args.args[0]["code"], "stop")
        snap = self.db.snapshot(self.t)
        self.assertEqual(len(snap["inbox"]), 1)
        self.assertEqual(snap["funds"][0]["exit"], "stop")
        self.db.configure({"remove": "SPY"}, self.t)
        self.assertEqual(self.db.prefs()["watches"], {})

    def test_missing_bars_retry_and_never_reuse_a_quote(self):
        def read(symbols, daily, c, attempt):
            if daily:
                return {s: fake(c["days"], 0 if s != "SPY" else 1) for s in symbols}
            if attempt != 1:
                return {}
            return {
                s: dict(
                    price=150.01,
                    at=c["due"].isoformat(),
                    received=at("09:35:30").isoformat(),
                )
                for s in symbols
            }

        for time in ["09:35:10", "09:35:30", "09:35:50", "09:40:20", "09:41:30"]:
            t = at(time)
            self.db.refresh(t, read, lambda: t)
        after = self.db.snapshot(t)
        self.assertEqual(after["funds"][0]["status"], "missing")
        self.assertIsNone(after["funds"][0]["bar"])
        self.assertEqual(
            [i["code"] for i in after["inbox"] if i["symbol"] == "SPY"],
            ["offline", "review"],
        )

    def test_loopback_refuses_cross_site_and_order_endpoints(self):
        with TemporaryDirectory() as tmp:
            http = server.ThreadingHTTPServer(
                ("127.0.0.1", 0), server.handler(self.db, Path(tmp))
            )
            threading.Thread(target=http.serve_forever, daemon=True).start()
            try:

                def req(method, path, headers):
                    client = HTTPConnection("127.0.0.1", http.server_port, timeout=4)
                    client.request(
                        method,
                        path,
                        body=json.dumps({"muted": True, "symbol": "SPY"}),
                        headers=headers,
                    )
                    result = client.getresponse()
                    result.read()
                    client.close()
                    return result.status

                self.assertEqual(req("GET", "/api/options", {}), 200)
                self.assertEqual(
                    req("GET", "/api/options", {"Origin": "https://other.invalid"}), 403
                )
                self.assertEqual(
                    req("GET", "/api/options", {"Host": "other.invalid"}), 403
                )
                self.assertEqual(req("POST", "/api/options", {}), 403)
                params = {
                    "Origin": f"http://127.0.0.1:{http.server_port}",
                    "Content-Type": "application/json",
                    "X-TradeBo": "plan",
                }
                self.assertEqual(req("POST", "/api/paper/orders", params), 403)
                self.assertEqual(req("POST", "/api/options", params), 200)
            finally:
                http.shutdown()
                http.server_close()
