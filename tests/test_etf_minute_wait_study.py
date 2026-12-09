import json
import sys
import unittest
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
from etf_minute_wait_study import WAITS, accumulate, stretches, totals


class ExpandedMinuteTests(unittest.TestCase):
    def test_boundary_gaps_censor_recovery_and_restart_price_reference(self):
        hi, lo = 500000, 499999
        scores = [hi] + [lo] * 13 + [None] + [lo] * 6 + [hi, hi]
        prices = [100 + i for i in range(len(scores))]
        events = stretches(scores, prices, 8, True)
        self.assertEqual(
            [
                (e["phase"], e["first"], e["last"], e["recovery"], e["bounded"])
                for e in events
            ],
            [
                ("before", 1, 7, None, True),
                ("eligible", 8, 13, None, False),
                ("eligible", 15, 20, 21, False),
            ],
        )
        self.assertAlmostEqual(events[1]["moves"][1], 113 / 108 - 1)
        self.assertAlmostEqual(events[2]["moves"][1], 120 / 115 - 1)
        g = totals()
        self.assertEqual(
            accumulate(g, scores, events[1:], True, 8, len(scores), "eligible"),
            ["warned", "warned", "unknown", "unknown"],
        )
        self.assertEqual([r["quick"] for r in g["rules"]], [0] * 4)

    def test_recovery_at_deadline_close_only_and_missing_receipts(self):
        scores = [500000] + [400000] * 5 + [500000, 400000]
        events = stretches(scores, [100] * 8, 0, False)
        t = totals()
        self.assertEqual(
            accumulate(t, scores, events, True, 0, 8, "history"),
            ["warned", "missed", "missed", "missed"],
        )
        self.assertEqual(t["rules"][1]["quick"], 1)
        self.assertTrue(all(v is None for v in events[-1]["moves"]))
        self.assertEqual(
            accumulate(t, scores, [], True, 8, 8, "eligible"), ["unknown"] * 4
        )
        self.assertFalse(accumulate(t, scores, [], True, 0, 8, "before"))
        self.assertFalse(accumulate(t, scores, [], None, 0, 8, "eligible"))

    def test_all_published_dates_reconcile_independently_from_minute_scores(self):
        folder = ROOT / "public/research/minute-waits"
        index = json.loads((folder / "index.json").read_bytes())
        tally = Counter()
        seen = set()
        for path in sorted(folder.glob("????-??.json")):
            for day, pair in json.loads(path.read_bytes())["days"].items():
                self.assertNotIn(day, seen)
                seen.add(day)
                for symbol, s in pair.items():
                    v = s["scores"]
                    n = len(v)
                    info = index["days"][day][symbol]
                    self.assertEqual(info["bars"], sum(x is not None for x in v))
                    self.assertEqual(n, info["expected"])
                    for phase, l, r in (
                        [("history", 0, n)]
                        if s["receipt"] is None
                        else [("before", 0, s["split"]), ("eligible", s["split"], n)]
                    ):
                        dayscores = v[l:r]
                        eligible = v[l : min(n - 1, r)]
                        key = symbol, phase
                        tally[key + ("minutes",)] += sum(
                            x is not None for x in dayscores
                        )
                        tally[key + ("lowDays",)] += any(
                            x is not None and x < 500000 for x in dayscores
                        )
                        tally[key + ("days",)] += any(x is not None for x in dayscores)
                        expected = [e for e in s["events"] if e["phase"] == phase]
                        # Independent streaming timer: one hit only when elapsed time equals the wait.
                        start = None
                        counts = [0] * 4
                        quick = [0] * 4
                        for i in range(l, r):
                            value = v[i]
                            if value is None or value >= 500000:
                                if (
                                    start is not None
                                    and value is not None
                                    and start > 0
                                    and v[start - 1] is not None
                                    and v[start - 1] >= 500000
                                ):
                                    for j, w in enumerate(WAITS):
                                        quick[j] += i - start <= w
                                start = None
                            else:
                                if start is None:
                                    start = i
                                elapsed = i - start
                                if i < n - 1 and elapsed in WAITS:
                                    counts[WAITS.index(elapsed)] += 1
                        for j, w in enumerate(WAITS):
                            self.assertEqual(
                                counts[j],
                                sum(e["moves"][j] is not None for e in expected),
                            )
                            tally[key + (w, "hits")] += counts[j]
                            tally[key + (w, "quick")] += quick[j]
                            if phase != "before" and s["action"] == "sell":
                                verdict = (
                                    "warned"
                                    if counts[j]
                                    else (
                                        "missed"
                                        if eligible and None not in eligible
                                        else "unknown"
                                    )
                                )
                                self.assertEqual(verdict, info["exits"][phase][j])
                                tally[key + (w, verdict)] += 1
        self.assertEqual(seen, set(index["days"]))
        for symbol, groups in index["summary"].items():
            for phase, total in groups.items():
                for k in ("minutes", "lowDays", "days"):
                    self.assertEqual(tally[symbol, phase, k], total[k])
                for w, row in zip(WAITS, total["rules"]):
                    for k in ("hits", "quick", "missed", "unknown"):
                        self.assertEqual(tally[symbol, phase, w, k], row[k])
