"""Generated trades only. No quotes or API credentials in fixtures."""

import sys
import unittest
import tempfile
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from test_etf_service import DAY, START, RECEIPT, sample, stamp, clock, M
from etf_store import Journal
from etf_stress import encoded
import etf_tencent as feed


def source(s="SPY", n=28):
    meta = [""] * 36
    meta[2], meta[30], meta[35] = s + ".AM", DAY + " 09:57:30", "USD"
    history = [f"09{30 + i} 49.00 {100 * i}" for i in range(n + 1)]
    return dict(
        code=0,
        data={
            "us" + s: dict(
                data=dict(data=history, date="20261215"), qt={"us" + s: meta}
            )
        },
    )


class KeylessTest(unittest.TestCase):
    def test_minute_end_and_running_bar(self):
        body = source()

        def read():
            return feed.parse(encoded(body), "SPY", DAY, START, START + 28 * M)

        slots = read()
        self.assertEqual(len(slots), 27)
        self.assertNotIn(stamp(0), slots)
        self.assertNotIn(stamp(28), slots)
        history = body["data"]["usSPY"]["data"]["data"]
        history[4] = "0934 48.90 300"
        del history[7]
        self.assertEqual([i for i in range(1, 28) if stamp(i) not in read()], [4, 7, 8])
        history.append(history[-1])
        with self.assertRaises(ValueError):
            read()

    def test_wrong_session_instrument_currency_and_volume(self):
        def read(body):
            return feed.parse(encoded(body), "SPY", DAY, START, START + 28 * M)

        for idx, val in [(35, "CAD"), (2, "VTI.AM"), (30, "2026-12-14 09:57:00")]:
            body = source()
            body["data"]["usSPY"]["qt"]["usSPY"][idx] = val
            with self.assertRaises(ValueError):
                read(body)
        for bad in ["0932 49.00 10", "0932 0 200", "0960 10 100", "0932 NaN 200"]:
            body = source()
            body["data"]["usSPY"]["data"]["data"][2] = bad
            with self.assertRaises(ValueError):
                read(body)
        body = source()
        body["data"]["usSPY"]["data"]["date"] = "20261214"
        with self.assertRaises(ValueError):
            read(body)

    def test_no_key_and_no_mutation(self):
        with (
            tempfile.TemporaryDirectory() as tmp,
            patch.object(
                feed, "model_at_open", return_value=(100, lambda x: x / 100, RECEIPT)
            ),
        ):
            root = Path(tmp)
            j = Journal(root / "test.sqlite")
            try:
                b = dict(sample(), sealedThrough=stamp(26))
                j.checkpoint(b, "published")

                def run(i):
                    return feed.collect(
                        root,
                        j,
                        clock(i),
                        fetch=lambda _: b"{}",
                        read=lambda s: encoded(source(s)),
                        clock=lambda: clock(i),
                    )

                r = run(41)
                self.assertEqual(r["version"], "etf-tencent-check-1")
                self.assertEqual(r["funds"]["VTI"]["revised"], [[21], [26]])
                self.assertEqual(r["funds"]["SPY"]["rows"][0][3:], [None, None])
                self.assertIsNone(run(45))
                self.assertEqual(j.load(DAY, "published"), b)
                self.assertEqual(
                    j.db.execute("select count(*) from tencent_checks").fetchone()[0], 1
                )
                self.assertEqual(
                    len(list((root / "comparisons").glob("TradeBo-Tencent-*"))), 1
                )
            finally:
                j.close()
