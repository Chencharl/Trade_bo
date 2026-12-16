"""Synthetic prices and simulated message delivery only."""

import copy
import json
import sys
import tempfile
import unittest
from datetime import timedelta
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))

import etf_band_review as review
import etf_bands as bands
from test_etf_service import (
    DAY,
    RECEIPT,
    START,
    Journal,
    clock,
    fw,
    sample,
    service,
    stamp,
    validate,
)

from backend import server

NEXT = "2026-12-16"


def calibration():
    return {
        "version": bands.VERSION,
        "funds": {
            s: {"dates": [DAY], "count": 30, "matched": 23, "radius": 0.02}
            for s in fw.SYMBOLS
        },
    }


def active(n=26):
    book = sample(n)
    # Shift these generated prices into day 2, when bands may first go live.
    book = json.loads(json.dumps(book).replace(DAY, NEXT))
    book["calibration"] = calibration()
    return book


def at(i):
    return stamp(i).replace(DAY, NEXT)


def score(px):
    return (px - 60) * 0.5 + 0.5


class BandTests(unittest.TestCase):
    def test_nearest_rank_freeze_independent_and_future_perturbation(self):
        self.assertEqual(review.p95([99] + list(range(19))), 18)
        self.assertIsNone(review.p95([]))

        def entry(day, base):
            return {
                "asOf": day + "T21:45:00Z",
                "funds": {
                    "SPY": {
                        "sample": {
                            "count": 100,
                            "p95": base,
                            "independent": 0.04,
                            "matched": 10,
                        }
                    },
                    "VTI": {
                        "sample": {
                            "count": 50,
                            "p95": 0.01,
                            "independent": None,
                            "matched": 0,
                        }
                    },
                },
            }

        report = {
            "days": {DAY: entry(DAY, 0.02), NEXT: entry(NEXT, 0.08)},
            "version": bands.VERSION,
            "modelHash": bands.LOCK["modelHash"],
        }
        self.assertIsNone(bands.profile(report, stamp(0)))
        first = bands.profile(report, at(0))
        self.assertEqual(
            first["funds"]["SPY"],
            {"count": 100, "radius": 0.04, "matched": 10, "dates": [DAY]},
        )
        self.assertEqual(first["funds"]["VTI"]["radius"], 0.01)
        second = bands.profile(report, "2026-12-17T14:30:00Z")
        self.assertEqual(second["funds"]["SPY"]["radius"], 0.08)
        report["days"][NEXT] = entry(NEXT, 1.34)
        self.assertEqual(bands.profile(report, at(0)), first)
        report["days"][DAY]["asOf"] = at(0)
        self.assertIsNone(bands.profile(report, at(0)))
        report["modelHash"] = "other"
        with self.assertRaises(ValueError):
            bands.profile(report, at(0))

    def test_grid_extrema_and_original_score_check(self):
        # Interior maximum at +0.003, minimum at the non-grid negative endpoint.
        def curve(px):
            return 0.51 - 100 * (px - 60.003) ** 2

        pair = bands.bounds(curve, [60], [0.5091], 0.0105)[0]
        self.assertAlmostEqual(pair[0], 0.51 - 100 * 0.0135**2)
        self.assertAlmostEqual(pair[1], 0.51)
        self.assertEqual(bands.bounds(score, [60], [0.5], 0), [[0.5, 0.5]])
        with self.assertRaises(ValueError):
            bands.bounds(score, [60], [0.51], 0.1)
        with self.assertRaises(ValueError):
            bands.bounds(score, [60], [0.5], float("nan"))

    def test_gap_reset_threshold_equality_and_unchanged_bars(self):
        b = active(28)
        f = b["funds"]["SPY"]
        for p in f["bars"]:
            p["score"] = 0.5
        original = copy.deepcopy(f)
        pairs = [
            (0.49, 0.5),
            (0.49, 0.5),
            (0.5, 0.51),
            (0.49, 0.51),
            None,
            (0.49, 0.51),
            (0.48, 0.52),
            (0.5, 0.5),
        ]
        f["ranges"] = {
            p["at"]: pair for p, pair in zip(f["bars"], pairs, strict=True) if pair
        }
        validate(b)
        self.assertEqual(
            [p["at"] for p, _ in bands.starts(f)], [at(21), at(24), at(26)]
        )
        self.assertEqual(list(fw.pending(b)), list(bands.pending(b)))
        self.assertEqual(fw.episodes(f["bars"], None, True), [])
        self.assertEqual(original, {k: v for k, v in f.items() if k != "ranges"})
        f["ranges"][at(21)] = [0.49, 0.499999]
        with self.assertRaises(ValueError):
            validate(b)

    def test_checkpoint_urgent_delivery_idempotence(self):
        b = active(21)
        f = b["funds"]["SPY"]
        f["bars"][0]["score"] = 0.5
        basis = (60, score, RECEIPT + timedelta(days=1))
        bands.capture(b, "SPY", basis)
        public = active(20)
        public.pop("calibration")
        now = clock(21) + timedelta(days=1)
        self.assertTrue(service.tick_due(now, b, "primary", public))
        sealed = service.checkpoint(public, b, now, "primary")
        self.assertEqual(sealed["funds"]["SPY"]["ranges"], f["ranges"])
        self.assertFalse(sealed["funds"]["SPY"]["episodes"])
        self.assertNotIn("ranges", sealed["funds"]["VTI"])
        key, title, body = next(fw.pending(sealed))
        self.assertIn("09:51", title)
        self.assertIn("50%", title)
        self.assertIn("five-minute", body)
        with (
            patch.object(fw, "bot_issues", return_value=[]),
            patch.object(
                fw, "gh", return_value=json.dumps({"number": 67, "created_at": at(22)})
            ) as api,
            patch.object(fw, "save"),
        ):
            fw.deliver(None, sealed)
            fw.deliver(None, sealed)
            self.assertEqual(api.call_count, 1)
            self.assertEqual(sealed["notices"][key]["number"], 67)
        self.assertFalse(list(fw.pending(sealed)))

    def test_journal_local_endpoint_and_frozen_history(self):
        b = active(21)
        b["funds"]["SPY"]["ranges"] = {at(21): [0.59, 0.62]}
        with (
            tempfile.TemporaryDirectory() as tmp,
            patch.object(server, "COMPARISONS", Path(tmp) / "comparisons"),
        ):
            journal = Journal(Path(tmp) / "quotes.sqlite")
            try:
                journal.checkpoint(b)
                self.assertIsNone(server.local_bands(DAY))
                latest = server.local_bands(NEXT)
                self.assertEqual(latest["funds"]["SPY"]["pair"], [0.59, 0.62])
                self.assertNotIn("price", json.dumps(latest))
                self.assertNotIn("digest", json.dumps(latest))
                b["funds"]["SPY"]["ranges"][at(21)][0] = 0.58
                with self.assertRaisesRegex(ValueError, "Changed score range"):
                    journal.checkpoint(b)
                b["calibration"]["funds"]["VTI"]["radius"] = 0.07
                with self.assertRaisesRegex(ValueError, "Changed band calibration"):
                    journal.checkpoint(b)
            finally:
                journal.close()

    def test_observed_coverage_uses_only_price_matches(self):
        series = [(stamp(i), 0.5, 0.49, 0.51) for i in (21, 22, 23)]
        self.assertIsNone(review.outside(series, {}, score))
        self.assertEqual(
            review.outside(series, {stamp(21): 60.02, stamp(23): 59.90}, score), [1, 2]
        )

    def test_matched_paths_missing_resets_and_half_is_high(self):
        minutes = [(stamp(i), 0.5, 0.49, 0.51) for i in range(21, 28)]
        self.assertEqual(review.five(minutes), [[], [stamp(26)], []])
        self.assertIsNone(review.five(minutes[:2] + minutes[3:]))
        f = sample(27)["funds"]["SPY"]
        first = copy.deepcopy(f)
        for p in f["bars"]:
            p["score"] = 0.5
        yahoo = {stamp(i): 59.98 for i in range(21, 28)}
        other = {stamp(i): 60.01 for i in range(21, 28) if i != 24}
        result = review.source_check(f, yahoo, other, score)
        self.assertEqual(result["yahoo"], [[], [stamp(26)]])
        self.assertIsNone(result["three"])
        self.assertEqual(result["sample"]["matched"], 6)
        self.assertAlmostEqual(result["sample"]["p95"], 0.02)
        self.assertAlmostEqual(result["sample"]["independent"], 0.01)
        self.assertEqual(first["episodes"], f["episodes"])

    def test_official_close_independent_of_bell_and_no_day_one_notification(self):
        book = sample(26)
        f = book["funds"]["SPY"]
        for p in f["bars"]:
            p["score"] = 0.5
        first = copy.deepcopy(book)
        ledger = {
            "events": [
                {"phase": phase, "date": DAY, "level": 60}
                for phase in ("open", "close")
            ]
        }
        receipt = {"score": 0.5, "recordedAt": stamp(415), "action": "hold"}
        prices = {stamp(i): 59.98 for i in range(21, 27)}
        with (
            patch.object(review, "checks", return_value={DAY: receipt}),
            patch.object(review, "model_at_open", return_value=(60, score, RECEIPT)),
        ):
            result = review.review_fund(book, "SPY", ledger, prices, prices)
            self.assertTrue(result["preview"])
            self.assertEqual(result["stress"], [[], [stamp(26)], []])
            self.assertEqual(result["crossings"], [])
            self.assertEqual(result["close"]["action"], "hold")
            self.assertNotIn("bell", result["close"])
            self.assertEqual(first, book)
            self.assertEqual(list(fw.pending(book)), [])
            f["priceOnly"].append({"at": stamp(390), "price": 59.99})
            result = review.review_fund(book, "SPY", ledger, prices, {stamp(390): 60})
            self.assertEqual(result["close"]["bell"], [False, None, True])
            self.assertEqual(receipt["action"], "hold")

    def test_late_or_mismatched_comparisons_do_not_enter_review(self):
        book = sample(21)
        report = {k: book[k] for k in ("day", "modelHash", "openAt")}
        rows = [[i, 60, 60, None, None] for i in range(1, 21)] + [
            [21, 60, 59, 0.6, 0.4]
        ]
        report.update(
            version=review.REVISION,
            afterClose=True,
            through=stamp(390),
            funds={"SPY": {"rows": rows, "retrieved": stamp(425)}},
        )
        self.assertEqual(
            review.aligned(report, book, "SPY", review.REVISION), {stamp(21): 59}
        )
        rows[-1][1] = 61
        with self.assertRaisesRegex(ValueError, "Changed first"):
            review.aligned(report, book, "SPY", review.REVISION)
        with self.assertRaisesRegex(ValueError, "Private"):
            review.run(Path("."), START, True, report)
