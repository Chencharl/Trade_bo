import copy
import json
import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import etf_minute_replay as study
from etf_sampling import read_bars
import test_spy_forward_open_monitor as fixture


class MinuteStudyTest(unittest.TestCase):
    def test_archived_bars_use_completed_minute_clock_and_leave_nulls_absent(self):
        start = datetime(2026, 12, 7, 14, 30, tzinfo=timezone.utc)
        end = start + timedelta(minutes=4)
        meta = dict(
            symbol="VTI",
            currency="USD",
            exchangeTimezoneName="America/New_York",
            instrumentType="ETF",
            dataGranularity="1m",
        )
        chart = dict(
            meta=meta,
            timestamp=[
                int((start + timedelta(minutes=i)).timestamp()) for i in (0, 1, 3, 4)
            ],
            indicators={"quote": [{"close": [50, None, 48, 1000]}]},
        )
        raw = json.dumps({"chart": {"result": [chart]}}).encode()
        with TemporaryDirectory() as folder:
            path = Path(folder) / "bars.json"
            with patch("etf_sampling.get", return_value=raw) as request:
                bars, digest = read_bars("VTI", start, end, archive=path)
                from_disk = read_bars("VTI", start, end, archive=path)
                self.assertEqual((bars, digest), from_disk)
                request.assert_called_once()
                self.assertEqual(list(bars.values()), [50, 48])
                self.assertEqual(
                    list(bars),
                    [study.iso(start + timedelta(minutes=1)), study.iso(end)],
                )
                with self.assertRaisesRegex(ValueError, "Unexpected minute feed"):
                    read_bars("SPY", start, end, archive=path)

    def test_missing_final_bar_stays_blank_and_later_closes_do_not_affect_inference(
        self,
    ):
        fixture.RecordedOpenTest.setUpClass()
        for symbol in ("SPY", "VTI"):
            day = study.DAYS[0]
            source = fixture.RecordedOpenTest.books[symbol, day, "close"]
            signal = source["events"][-1]
            opening = source["events"][-2]
            start = datetime.fromisoformat(opening["marketAt"])
            end = datetime.fromisoformat(signal["marketAt"])
            known = study.iso(start + timedelta(minutes=1))
            bars = {known: signal["level"] * study.PROTOCOLS[symbol]["baseClose"] / 100}
            r = dict(
                version="etf-recovery-replay-1",
                symbol=symbol,
                day=day,
                openAt=study.iso(start),
                closeAt=study.iso(end),
                openingRecordedAt=opening["recordedAt"],
                replay=[],
                **{k: study.PROTOCOLS[symbol][k] for k in ("modelHash", "seedHash")},
            )
            first = study.score_session(symbol, day, start, end, bars, source, r)
            self.assertEqual(len(first["scores"]), 390)
            self.assertEqual(first["scores"].count(None), 389)
            self.assertIsNone(first["scores"][-1])
            self.assertAlmostEqual(
                first["scores"][0] / 1_000_000,
                signal["signal"]["probability"],
                delta=1.1e-6,
            )
            later = copy.deepcopy(
                fixture.RecordedOpenTest.books[symbol, "2026-12-08", "close"]
            )
            for event in later["events"]:
                if event["date"] > day or (
                    event["date"] == day and event["phase"] == "close"
                ):
                    event["level"] *= 1.1
            self.assertEqual(
                first, study.score_session(symbol, day, start, end, bars, later, r)
            )
