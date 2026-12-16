"""After-close comparisons. Publish summaries only, never change minute or order ledgers."""

import argparse
import http.client
import json
import math
from datetime import UTC, datetime
from pathlib import Path

import etf_bands as bands
import numpy as np
from etf_forward_checks import checks
from etf_intraday import model_at_open
from etf_minute_forward import MINUTE, NY, SYMBOLS, episodes
from etf_revisions import VERSION as REVISION
from etf_store import validate
from etf_stress import encoded
from etf_tencent import VERSION as TENCENT
from etf_tencent import download, parse
from spy_forward import iso
from spy_forward_ops import LEDGERS, REPO, bot_issue_titles, gh
from spy_forward_publish import publish_snapshot

stamp = datetime.fromisoformat


def p95(values):
    return sorted(values)[math.ceil(len(values) * 0.95) - 1] if values else None


def five(points):
    # Points contain only real, common eligible minute ends.
    enough = any(
        stamp(points[i][0]) - stamp(points[i - 5][0]) == 5 * MINUTE
        for i in range(5, len(points))
    )
    if not enough:
        return None

    def marks(k):
        bars = [{"at": p[0], "score": p[k]} for p in points]
        return [e["five"]["at"] for e in episodes(bars, None, True) if e["five"]]

    return [marks(i) for i in range(1, len(points[0]))]


def aligned(report, book, symbol, version):
    if not report:
        return {}
    if not (
        report["version"] == version
        and report["afterClose"] is True
        and report["through"] == book["closeAt"]
        and all(report[k] == book[k] for k in ("day", "modelHash", "openAt"))
    ):
        raise ValueError("Incompatible price review")
    start = stamp(book["openAt"])
    f = book["funds"][symbol]
    data = report["funds"][symbol]
    if stamp(data["retrieved"]) < stamp(book["closeAt"]) + 30 * MINUTE:
        raise ValueError("Price review arrived too early")
    rows = data["rows"]
    source = sorted(f.get("priceOnly", []) + f["bars"], key=lambda p: p["at"])
    if len(source) != len(rows):
        raise ValueError("Different sample count")
    out = {}
    for p, (m, px, q, x, y) in zip(source, rows, strict=True):
        at = p["at"]
        if stamp(at) != start + m * MINUTE or p["price"] != px or p.get("score") != x:
            raise ValueError("Changed first reading")
        if q is not None and (x is not None or at == book["closeAt"]):
            if (
                not math.isfinite(q)
                or q <= 0
                or (x is not None and (y is None or not 0 <= y <= 1))
            ):
                raise ValueError("Invalid paired minute")
            out[at] = q
    return out


def source_check(f, yahoo, other, score):
    common = [p for p in f["bars"] if p["at"] in yahoo]
    third = [p for p in common if p["at"] in other]

    def gaps(points, source):
        return [abs(source[p["at"]] - p["price"]) for p in points]

    def replay(points, *sources):
        if not points:
            return None
        paths = [
            score(np.asarray([d[p["at"]] for p in points], dtype=float))
            for d in sources
        ]
        return five(
            [
                (p["at"], p["score"], *[v[i] for v in paths])
                for i, p in enumerate(points)
            ]
        )

    sample = None
    if common:
        sample = {
            "p95": p95(gaps(common, yahoo)),
            "count": len(common),
            "independent": p95(gaps(third, other)),
            "matched": len(third),
        }
    return {
        "sample": sample,
        "yahoo": replay(common, yahoo),
        "three": replay(third, yahoo, other),
    }


def outside(series, prices, score):
    """Count later scores outside the grid on exactly the shared timestamps."""
    rows = [(at, lo, hi) for at, _, lo, hi in series if at in prices]
    if not rows:
        return None
    values = score(np.asarray([prices[at] for at, _, _ in rows], dtype=float))
    misses = sum(
        int(not lo - 1e-12 <= x <= hi + 1e-12)
        for (_, lo, hi), x in zip(rows, values, strict=True)
    )
    return [misses, len(rows)]


def review_fund(book, s, ledger, yahoo, other):
    day = book["day"]
    f = book["funds"][s]
    official = checks(ledger, s).get(day)
    basis = model_at_open(ledger, s, day)
    result = {
        "sample": None,
        "yahoo": None,
        "three": None,
        "stress": None,
        "latest": None,
        "crossings": [],
        "profile": None,
        "preview": False,
        "close": None,
        "scored": len(f["bars"]),
        "covered": len(f.get("ranges", {})),
    }
    if official:
        result["close"] = {k: official[k] for k in ("score", "action", "recordedAt")}
    if not basis:
        if f["bars"]:
            raise ValueError("Cannot verify opening for scored minutes")
        return result
    op, score, receipt = basis
    if f["receipt"] and stamp(f["receipt"]) != receipt:
        raise ValueError("Different opening")
    result.update(source_check(f, yahoo, other, score))
    profile = book.get("calibration", {}).get("funds", {}).get(s)
    # The first day has no causal interval. Label its diagnostic separately.
    if not profile and day == bands.DATES[0] and result["sample"]:
        profile = bands.summarize({day: result["sample"]})
        result["preview"] = True
    if official and official["score"] is not None:
        # Require the first bell tick before comparing any later bell prices.
        bell = book["closeAt"]
        first = next(
            (p["price"] for p in f.get("priceOnly", []) if p["at"] == bell), None
        )
        if first is not None:
            result["close"]["bell"] = [
                bool(
                    (score(np.array([px], dtype=float))[0] < bands.THRESHOLD)
                    == (official["score"] < bands.THRESHOLD)
                )
                if px is not None
                else None
                for px in (first, yahoo.get(bell), other.get(bell))
            ]
    if not profile:
        return result
    if (
        official
        and official["score"] is not None
        and (
            (official["score"] < bands.THRESHOLD)
            != (official["action"] in ("sell", "cash"))
        )
    ):
        raise ValueError("Close disagrees with frozen score threshold")
    result["profile"] = profile
    radius = profile["radius"]
    pts = f["bars"]
    if pts:
        expected = bands.bounds(
            score, [p["price"] for p in pts], [p["score"] for p in pts], radius
        )
        series = []
        for p, pair in zip(pts, expected, strict=True):
            original = f.get("ranges", {}).get(p["at"])
            if original is not None and not np.allclose(
                pair, original, rtol=0, atol=1e-12
            ):
                raise ValueError("Published band disagrees with replay")
            if original is not None or result["preview"]:
                series.append((p["at"], p["score"], *(original or pair)))
        result["outside"] = {
            "yahoo": outside(series, yahoo, score),
            "third": outside(
                series, {k: v for k, v in other.items() if k in yahoo}, score
            ),
        }
        result["stress"] = five(series)
        result["crossings"] = [p["at"] for p, _ in bands.starts(f)]
        if series and series[-1][0] == pts[-1]["at"]:
            result["latest"] = list(series[-1])
    if official and official["score"] is not None:
        events = {e["phase"]: e for e in ledger["events"] if e["date"] == day}
        # Use the exact ledger close/open ratio; intraday prices never settle an order.
        price = op * events["close"]["level"] / events["open"]["level"]
        result["close"]["range"] = bands.bounds(
            score, [price], [official["score"]], radius
        )[0]
    return result


def build_day(root, day, now, reference=None):
    def read(name):
        return json.loads((root / name).read_bytes())

    book = read(f"minute-forward/{day}.json")
    validate(book)
    end = stamp(book["closeAt"])
    if book["day"] != day or not book["finished"] or now < end + 30 * MINUTE:
        return None
    rev = f"revisions/{day}.json"
    reread = read(rev) if day in bands.DATES and (root / rev).exists() else None
    if reread and not reread.get("afterClose"):
        reread = None
    funds = {}
    for s in SYMBOLS:
        yahoo = aligned(reread, book, s, REVISION)
        other = {}
        if reference:
            other = aligned(reference, book, s, TENCENT)
        elif yahoo and day == now.astimezone(NY).date().isoformat():
            try:
                other = parse(download(s), s, day, stamp(book["openAt"]), end)
            except (
                OSError,
                ValueError,
                RuntimeError,
                KeyError,
                TypeError,
                IndexError,
                http.client.HTTPException,
            ) as exc:
                print(s, "independent check unavailable", type(exc).__name__)
        funds[s] = review_fund(book, s, read(LEDGERS[s]), yahoo, other)
    return {"asOf": iso(now), "funds": funds}


def notify(day, s, f):
    title = f"TradeBo {s} · score range review · {day} ET"
    if title in bot_issue_titles():
        return

    def show(values):
        return (
            ", ".join(stamp(v).astimezone(NY).strftime("%H:%M") for v in values)
            or "none"
        )

    info = f["close"]
    crossing = info.get("range")
    status = (
        "unknown"
        if not crossing
        else ("sensitive" if crossing[0] < 0.5 <= crossing[1] else "stable")
    )
    five_text = "not enough shared minutes"
    if f["stress"]:
        real, low, high = f["stress"]
        five_text = f"recorded {show(real)}, lower scores {show(low)}, upper scores {show(high)}"
    if f["yahoo"]:
        first, revised = f["yahoo"]
        five_text += f". Yahoo pairs: first {show(first)}, revised {show(revised)}"
    if f["three"]:
        first, revised, third = f["three"]
        five_text += f". Matched minutes: first {show(first)}, revised {show(revised)}, Tencent {show(third)}"
    body = (
        f"{s} · {day} ET. Minutes entering a range across 50%: {show(f['crossings'])}. "
        f"Five-minute confirmations on covered minutes: {five_text}. "
        f"Official close: {info['action']} ({status} under the price test). "
        f"[Review](https://chencharl.github.io/Trade_bo/?session={day}#lab-open)"
    )
    gh(
        "api",
        "--method",
        "POST",
        f"repos/{REPO}/issues",
        "--input",
        "-",
        payload={"title": title, "body": body, "assignees": ["Chencharl"]},
    )


def run(root, now, publish=False, reference=None):
    path = root / bands.FILE
    before = path.read_bytes() if path.exists() else None
    report = (
        json.loads(before)
        if before
        else {
            "version": bands.VERSION,
            "modelHash": bands.LOCK["modelHash"],
            "days": {},
        }
    )
    if publish and reference:
        raise ValueError("Private input may only be used offline")
    if (
        report["version"] != bands.VERSION
        or report["modelHash"] != bands.LOCK["modelHash"]
    ):
        raise ValueError("Incompatible score archive")
    today = now.astimezone(NY).date().isoformat()
    for file in sorted((root / "minute-forward").glob("????-??-??.json")):
        day = file.stem
        if not bands.DATES[0] <= day <= today:
            continue
        old = report["days"].get(day)
        # Never change prior calibration history after the session's ET date.
        if old and (
            day < today
            or all(
                f["close"]
                and (
                    day not in bands.DATES
                    or (
                        f["sample"]
                        and f["sample"]["count"]
                        == f["scored"]
                        == f["sample"]["matched"]
                    )
                )
                for f in old["funds"].values()
            )
        ):
            continue
        ref = reference if reference and reference["day"] == day else None
        item = build_day(root, day, now, ref)
        if not item:
            continue
        if old:
            for s, f in old["funds"].items():
                prior = f["sample"]
                new = item["funds"][s]
                if prior and (
                    not new["sample"] or prior["matched"] > new["sample"]["matched"]
                ):
                    # Preserve the better matched sample even if a provider goes
                    # offline while we wait for the official closing receipt.
                    if not f["close"] and new["close"]:
                        item["funds"][s] = {**f, "close": new["close"]}
                    else:
                        item["funds"][s] = f
            if old["funds"] == item["funds"]:
                continue
        report["days"][day] = item
    body = encoded(report)
    if report["days"] and body != before:
        if publish:
            publish_snapshot(
                bands.FILE,
                body,
                before,
                "Review ETF score ranges and five-minute confirmations",
            )
        path.write_bytes(body)
    if publish:
        for day, item in report["days"].items():
            if day != today:
                continue
            for s, f in item["funds"].items():
                close = f.get("close") or {}
                pair = close.get("range")
                if close and (
                    f["crossings"]
                    or (pair and pair[0] < 0.5 <= pair[1] and not f["preview"])
                ):
                    notify(day, s, f)
    return report


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("directory", type=Path)
    p.add_argument("--reference", type=Path)
    p.add_argument("--publish", action="store_true")
    args = p.parse_args()
    if args.reference and args.publish:
        p.error("Private input may only be used for offline review")
    run(
        args.directory,
        datetime.now(UTC),
        args.publish,
        json.loads(args.reference.read_bytes()) if args.reference else None,
    )
