"""Synthetic, isolated integration checks for option evidence and matched observation arithmetic."""

import json
import sys
import threading
import unittest
from datetime import datetime, timedelta
from functools import partial
from http.client import HTTPConnection
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import install_option_plans as installer
import option_chain as chain
import option_forward as study
import option_plans as op
import option_server as server
from test_option_chain import NOW, EXP, record, source


def bar(t, price):
    return {
        "at": op.timing(t)["due"].isoformat(),
        "received": t.isoformat(),
        "price": price,
    }


class Study(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / "test.sqlite"
        self.d = server.Desk(self.path)
        self.addCleanup(lambda: self.d.db.close())
        self.key = op.VERSION + ":" + op.timing(NOW)["day"]
        self.plan = {
            "side": "put",
            "loaded": (NOW - op.FIVE).isoformat(),
            "levels": {"put": {"trigger": 100, "limit": 99, "target": 96, "stop": 102}},
        }
        self.d.put(self.key, {"IWM": self.plan})
        self.d.db.commit()

    def check(self, at=NOW, price=100):
        self.d.prices = {"IWM": bar(at, price)} if price else {}
        events = []
        with self.d.db:
            self.d.snapshot(at, events)
        return events

    def capture(self, at=NOW, provider=None):
        self.d.chain_step(
            lambda: at,
            partial(chain.scan, provider=provider or (lambda s: source(s, time=at))),
        )

    def observe(self, at=NOW):
        self.check(at)
        self.capture(at)

    def signals(self, t=NOW):
        return study.board(self.d.db, t)["signals"]

    def test_untriggered_preview_earlier_dates_and_late_plan_never_count(self):
        self.check(NOW - timedelta(days=1))
        self.check(NOW, 98)
        self.d.put(self.key, {"IWM": {**self.plan, "loaded": NOW.isoformat()}})
        self.check(NOW + op.FIVE, 98)
        self.assertFalse(self.signals())
        when = NOW + 2 * op.FIVE
        self.d.put(self.key, {"IWM": {**self.plan, "loaded": when.isoformat()}})
        self.check(when)
        self.capture(when)
        self.assertFalse(self.signals())
        self.assertEqual(study.board(self.d.db, when)["coverage"]["seen"], {"IWM": 3})

    def test_raw_market_evidence_is_local_and_deduplicated_even_after_restart(self):
        self.check()
        provider = lambda s: source(
            s,
            custom=[
                record(k, ask=2.51 if k == 100 else 2.55, secret="not a market field")
                for k in [70, 99, 100, 101, 109]
            ],
        )
        self.capture(provider=provider)
        first = self.signals()[0]
        body = study.archive(self.d.db, first["snapshot"])
        self.assertNotIn(b"not a market field", body)
        self.assertEqual(len(json.loads(body)["chain"][0]["rows"]), 5)
        self.assertNotIn("_chain", json.dumps(self.d.snapshot(NOW)))
        self.d.db.close()
        self.d = server.Desk(self.path)
        self.d.refresh(NOW, lambda *args: {}, lambda: NOW)
        self.capture()
        self.assertEqual(len(self.signals()), 1)
        self.assertEqual(body, study.archive(self.d.db, first["snapshot"]))
        self.assertEqual(first["initial"]["occ"], "IWM270129P00100000")
        self.assertEqual(self.d.prefs()["watches"], {})
        self.assertNotIn("fill", json.dumps(self.signals()))

    def test_three_funds_archive_different_outcomes_and_retry_only_within_bar(self):
        self.d.put(self.key, {s: self.plan for s in (*study.FUNDS, "SPY")})
        self.d.prices = {s: bar(NOW, 100) for s in (*study.FUNDS, "SPY")}
        self.d.snapshot(NOW, [])

        def provider(s):
            if s == "XLE":
                return source(
                    s, custom=[record(k, s, volume=None) for k in (99, 100, 101)]
                )
            if s == "IWM":
                return source(s, time=NOW - op.FIVE)
            return source(s)

        self.capture(provider=provider)
        lookup = {x["symbol"]: x for x in self.signals()}
        self.assertEqual(set(lookup), set(study.FUNDS))
        self.assertEqual(lookup["XLE"]["reason"], "filtered")
        self.assertEqual(lookup["IWM"]["reason"], "stale")
        self.assertIsNone(lookup["IWM"]["initial"])
        self.assertTrue(lookup["XLF"]["initial"]["occ"].startswith("XLF"))
        self.capture(NOW + timedelta(seconds=41))
        self.assertEqual(len(self.signals()), 3)
        self.assertEqual(sum(bool(x["initial"]) for x in self.signals()), 2)
        self.check(NOW + op.FIVE)
        self.assertEqual(self.signals(NOW + 2 * op.FIVE)[0]["reason"], "missing")

    def test_duplicate_poll_changed_top_and_new_bars_keep_distinct_receipts(self):
        self.observe()
        t = NOW + timedelta(seconds=72)
        self.capture(
            t,
            lambda s: source(
                s,
                time=t,
                custom=[
                    record(k, s, time=t, ask=2.50 if k == 101 else 2.55)
                    for k in (99, 100, 101)
                ],
            ),
        )
        self.assertEqual([x["initial"]["strike"] for x in self.signals(t)], [100, 101])
        self.observe(NOW + op.FIVE)
        self.assertEqual(len(self.signals()), 3)
        ended = NOW + 2 * op.FIVE
        alerts = self.check(ended, 96)
        self.assertEqual(len([e for e in alerts if e["code"] == "study"]), 2)
        self.assertTrue(
            all(x["ending"]["reason"] == "target" for x in self.signals(ended))
        )
        self.assertEqual(len(study.pending(self.d.db, ended)), 1)
        self.assertFalse(self.check(ended, 96))

    def test_locked_target_exit_far_from_strike_and_exact_side(self):
        self.observe()
        self.plan["levels"]["put"]["target"] = 80
        self.d.put(self.key, {"IWM": self.plan})
        t = NOW + op.FIVE
        self.check(t, 93)

        def result(s):
            return source(
                s,
                time=t,
                price=93,
                custom=[
                    record(
                        100,
                        s,
                        time=t,
                        ask=7.5,
                        bid=7.2,
                        impliedVolatility=0.19,
                        volume=1,
                    )
                ],
            )

        self.d.exit_step(lambda: t, partial(study.read_exit, provider=result))
        x = self.signals(t)[0]
        self.assertEqual(x["final"]["occ"], x["initial"]["occ"])
        self.assertAlmostEqual(x["change"], -7)
        self.assertEqual(x["ending"]["gaps"], 0)
        self.assertEqual(x["ending"]["reason"], "target")
        self.assertAlmostEqual(x["parts"]["quoteChange"], 469)
        self.assertAlmostEqual(x["parts"]["spread"], -16)
        self.assertGreater(x["parts"]["direction"], 0)
        self.assertLess(x["parts"]["iv"], 0)
        self.assertLess(x["parts"]["time"], 0)
        retry = Mock()
        self.d.exit_step(lambda: t, retry)
        retry.assert_not_called()
        self.assertEqual(x, self.signals(t)[0])

    def test_missing_window_wrong_code_or_late_exit_do_not_make_a_result(self):
        self.observe()
        t = NOW + 2 * op.FIVE
        self.check(t, 102)
        self.assertEqual(self.signals(t)[0]["ending"]["gaps"], 1)
        self.assertEqual(self.signals(t)[0]["ending"]["reason"], "stop")
        for n, settings in enumerate(
            ({"custom": [record(101)]}, {"time": NOW}, {"price": 99})
        ):
            at = t + timedelta(seconds=n * 20)
            self.d.exit_step(
                lambda: at,
                partial(
                    study.read_exit,
                    provider=lambda s, settings=settings: source(
                        s, **{"price": 102, "time": at, **settings}
                    ),
                ),
            )
        self.assertIsNone(self.signals(t)[0]["parts"])
        self.assertFalse(study.pending(self.d.db, t + timedelta(seconds=135)))

    def test_fifth_day_early_close_after_sleep_never_uses_next_price(self):
        self.observe()
        wake = datetime.fromisoformat("2026-12-24T17:36:00+00:00")
        self.check(wake, 105)
        x = self.signals(wake)[0]
        self.assertEqual(x["ending"]["at"], "2026-12-24T17:30:00+00:00")
        self.assertEqual(x["ending"]["reason"], "time")
        self.assertEqual(x["ending"]["gaps"], 76 + 77 * 3 + 36)
        self.assertIsNone(x["change"])
        self.assertFalse(study.pending(self.d.db, wake))

    def test_direction_time_iv_and_friction_reconcile_independently(self):
        self.observe()
        a = self.signals()[0]["initial"]
        b = {
            **a,
            "spotAt": (NOW + timedelta(days=2)).isoformat(),
            "bid": 2.1,
            "ask": 2.3,
        }
        m = study.attribute("put", a, b)
        self.assertEqual(m["direction"], 0)
        self.assertEqual(m["iv"], 0)
        self.assertLess(m["time"], 0)
        self.assertAlmostEqual(m["spread"], -11)
        self.assertAlmostEqual(m["mid"], -30)
        self.assertAlmostEqual(m["quoteChange"], -41)
        for side in ["call", "put"]:
            x = study.attribute(side, a, {**b, "iv": 0.3, "spot": 101})
            self.assertAlmostEqual(
                sum(x[k] for k in ("direction", "time", "spread", "iv", "residual")),
                x["quoteChange"],
            )
            self.assertGreater(x["iv"], 0)
            self.assertEqual(x["direction"] > 0, side == "call")
        with self.assertRaises(ValueError):
            study.attribute("put", a, {**b, "occ": "another"})

    def test_private_evidence_is_same_origin_only(self):
        self.observe()
        key = self.signals()[0]["snapshot"]
        http = server.ThreadingHTTPServer(
            ("127.0.0.1", 0), server.handler(self.d, self.path.parent)
        )
        threading.Thread(target=http.serve_forever, daemon=True).start()
        try:
            for suffix, headers, code in [
                (key, {}, 200),
                (key, {"Origin": "https://example.com"}, 403),
                ("bad", {}, 404),
                (key + 999, {}, 404),
            ]:
                client = HTTPConnection("127.0.0.1", http.server_port, timeout=2)
                client.request(
                    "GET", f"/api/options/evidence/{suffix}", headers=headers
                )
                response = client.getresponse()
                self.assertEqual(response.status, code)
                result = json.loads(response.read())
                if code == 200:
                    self.assertEqual(result["screen"]["version"], chain.VERSION)
                else:
                    self.assertFalse(result)
                client.close()
        finally:
            http.shutdown()
            http.server_close()

    def test_direction_without_a_contract_remains_observable(self):
        self.check()
        self.capture(
            provider=lambda s: source(
                s, custom=[record(k, volume=0) for k in (99, 100, 101)]
            )
        )
        t = NOW + op.FIVE
        self.assertNotIn("study", [e["code"] for e in self.check(t, 96)])
        signal = self.signals(t)[0]
        self.assertEqual(signal["reason"], "filtered")
        self.assertAlmostEqual(signal["change"], -4)
        self.assertEqual(signal["ending"]["reason"], "target")
        self.assertIsNone(signal["parts"])
        self.assertFalse(study.pending(self.d.db, t))

    def test_mac_receipt_has_et_time_standard_premium_and_exit_instruction(self):
        self.observe()
        event = next(e for e in self.check() if e["code"] == "chain")
        with patch.object(server.subprocess, "run") as notify:
            self.assertTrue(server.desktop(event))
            self.assertIn("09:35 ET", notify.call_args.args[0][-1])
            self.assertIn("$251.00/张", notify.call_args.args[0][-1])
            end = next(e for e in self.check(NOW + op.FIVE, 96) if e["code"] == "study")
            self.assertTrue(server.desktop(end))
            self.assertIn("09:40 ET", notify.call_args.args[0][-1])
            self.assertIn("卖出平仓", notify.call_args.args[0][-1])

    def test_login_agent_start_retries_transient_label_release_only(self):
        with (
            patch.object(installer, "unload") as unload,
            patch.object(installer.time, "sleep"),
            patch.object(installer.subprocess, "run") as run,
        ):
            run.side_effect = [Mock(returncode=5), Mock(returncode=0)]
            installer.restart()
            unload.assert_called_once()
            self.assertEqual(run.call_count, 2)
            run.side_effect = [Mock(returncode=2)]
            with self.assertRaisesRegex(SystemExit, "launchctl 2"):
                installer.restart()
            self.assertEqual(run.call_count, 3)
