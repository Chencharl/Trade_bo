import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch, Mock

from backend import server

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import etf_sip as sip
from test_etf_service import DAY, START, RECEIPT, clock, stamp, sample, M
from etf_store import Journal
from etf_stress import encoded


def bars(n=26):
    return {
        "bars": {
            s: [
                dict(t=stamp(i - 1), c=49 if s == "SPY" else 51, v=5)
                for i in range(1, n + 1)
            ]
            for s in sip.SYMBOLS
        },
        "next_page_token": None,
    }


def basis(_r, symbol, day):
    return (100, lambda prices: prices / 100, RECEIPT)


class SipCheck(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name)
        self.j = Journal(self.path / "test.sqlite")
        self.addCleanup(self.j.close)
        self.book = sample()
        self.book["sealedThrough"] = stamp(26)
        self.j.checkpoint(self.book, "published")
        self.patcher = patch.object(sip, "model_at_open", side_effect=basis)
        self.patcher.start()
        self.addCleanup(self.patcher.stop)
        self.keys = ("PK" + "z" * 16, "fixture-" + "z" * 32)

    def test_times_volume_windows_and_no_live_edits(self):
        data = bars()
        before = encoded(self.book)
        end = START + 26 * M
        ledgers = dict.fromkeys(sip.SYMBOLS)

        def run():
            return sip.review(self.book, ledgers, encoded(data), end, clock(42))

        report = run()
        a, b = report["funds"]["SPY"], report["funds"]["VTI"]
        self.assertEqual(a["rows"][0], [1, 60, 49, None, None])
        self.assertEqual(a["rows"][-1], [26, 60, 49, 0.6, 0.49])
        self.assertEqual(a["original"], [[], []])
        self.assertEqual(a["revised"], [[21], [26]])
        self.assertEqual(b["revised"], [[], []])
        data["bars"]["SPY"][22]["v"] = 0
        self.assertEqual(run()["funds"]["SPY"]["revised"], [[21, 24], []])
        self.assertEqual(encoded(self.book), before)
        with self.assertRaises(ValueError):
            sip.review(self.book, ledgers, encoded(data), end, clock(41))
        self.book["funds"]["SPY"]["bars"][0]["score"] = 0.1
        with self.assertRaisesRegex(ValueError, "reproduce"):
            run()

    def test_rejects_page_wrong_fund_edges_duplicates_and_invalid_prices(self):
        def parse(d):
            sip.parse(encoded(d), START, START + 26 * M)

        d = bars()
        for bad in [dict(d, next_page_token="more"), dict(bars={"QQQ": []}), bars(27)]:
            with self.assertRaises(ValueError):
                parse(bad)
        for issue in [
            dict(t=stamp(0)),
            dict(t=clock(1).isoformat()),
            dict(t=stamp(-1)),
            dict(c=0),
            dict(c=True),
            dict(v=-1),
        ]:
            bad = bars()
            bad["bars"]["SPY"][1].update(issue)
            with self.assertRaises(ValueError):
                parse(bad)
        partial = bars()
        del partial["bars"]["VTI"]
        self.assertEqual(sip.parse(encoded(partial), START, START + 26 * M)["VTI"], {})

    def test_journal_private_and_backoff(self):
        read = Mock(return_value=encoded(bars()))

        def collect(i):
            sip.sync(
                self.path,
                self.j,
                clock(i),
                self.keys,
                lambda _: b"{}",
                read,
                lambda: clock(i),
            )

        collect(42)
        collect(47)
        self.assertEqual(read.call_count, 1)
        file = self.path / "comparisons" / ("TradeBo-SIP-" + DAY + ".json")
        self.assertEqual(file.stat().st_mode & 0o077, 0)
        self.assertNotIn(self.keys[1].encode(), file.read_bytes())
        self.assertEqual(self.j.load(DAY, "published"), self.book)
        self.assertIsNone(self.j.load(DAY))
        prior = json.loads(file.read_bytes())
        sip.store(self.j.db, prior)
        prior["funds"]["VTI"]["rows"] = []
        with self.assertRaises(ValueError):
            sip.store(self.j.db, prior)
        collect(59)
        self.assertEqual(
            self.j.db.execute("select count(*) from sip_checks").fetchone()[0], 2
        )

    def test_final_overrides_cooldown_and_partial_retries(self):
        self.j.checkpoint(dict(sample(390), sealedThrough=stamp(390)), "published")
        data = bars(390)
        data["bars"]["VTI"][150]["v"] = 0

        def run(i):
            sip.sync(
                self.path,
                self.j,
                clock(i),
                self.keys,
                lambda _: b"{}",
                lambda *_: encoded(data),
                lambda: clock(i),
            )
            return json.loads(
                (
                    self.path / "comparisons" / ("TradeBo-SIP-" + DAY + ".json")
                ).read_bytes()
            )

        self.assertFalse(run(415)["afterClose"])
        self.assertTrue(run(420)["afterClose"])
        data = bars(390)
        report = run(481)
        self.assertIsNotNone(report["funds"]["VTI"]["rows"][150][2])
        self.assertIsNone(report["funds"]["SPY"]["rows"][-1][4])
        self.assertEqual(run(560), report)

    def test_keychain_only_and_no_redirect_or_error_echo(self):
        with (
            patch.object(sip, "HOME", self.path),
            patch.object(sip, "keychain") as vault,
        ):
            self.assertIsNone(sip.credentials())
            vault.assert_not_called()
            (self.path / "sip.enabled").touch()
            vault.return_value.get_password.return_value = "\n".join(self.keys)
            self.assertEqual(sip.credentials(), self.keys)
        with self.assertRaises(ValueError):
            sip.checked_keys("AK" + "x" * 20, self.keys[1])
        for code in [302, 401, 403, 500]:
            with patch.object(sip.http.client, "HTTPSConnection") as http:
                conn = http.return_value
                reply = conn.getresponse.return_value
                reply.status = code
                reply.read.return_value = self.keys[1].encode()
                with self.assertRaises((RuntimeError, PermissionError)) as err:
                    sip.download(START, START + 26 * M, self.keys)
                http.assert_called_once_with("data.alpaca.markets", timeout=12)
                conn.request.assert_called_once()
                _, url = conn.request.call_args.args
                self.assertIn("feed=sip", url)
                self.assertIn("adjustment=raw", url)
                self.assertIn("14%3A55%3A00", url)
                reply.read.assert_not_called()
                for value in self.keys:
                    self.assertNotIn(value, url + str(err.exception))

    def test_loopback_endpoint_exposes_only_named_reports(self):
        h = object.__new__(server.Handler)
        h.headers = {"Host": "localhost"}
        h._json = lambda status, obj: status
        path = self.path / ("TradeBo-SIP-" + DAY + ".json")
        path.write_bytes(encoded(dict(version=sip.VERSION, day=DAY)))
        with patch.object(server, "COMPARISONS", self.path):
            h.path = "/api/etf-sip/../sip.enabled"
            self.assertEqual(h.do_GET(), 400)
            h.path = "/api/etf-sip/" + DAY
            self.assertEqual(h.do_GET(), 200)
            h.headers["Origin"] = "https://example.org"
            self.assertEqual(h.do_GET(), 403)
