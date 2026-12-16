"""Offline boundary check on the complete paired dates in the price stress study."""

import argparse
import json
from datetime import datetime
from pathlib import Path

import etf_bands as bands
import etf_price_stress as history
import numpy as np
from etf_band_review import five


def verify(cache):
    index = json.loads((history.STUDY / "index.json").read_bytes())
    study = json.loads((history.STUDY.parent / "price-stress.json").read_bytes())
    if (
        study["version"] != history.VERSION
        or study["day"] != bands.DATES[0]
        or study["modelHash"] != bands.LOCK["modelHash"]
        or study["commit"] != history.COMMIT
    ):
        raise ValueError("Different boundary study")
    cal = history.get_calendar("XNYS", start="2021-01-01", end=history.END)
    for s in history.FUNDS:
        # Existing published calibration is in cents, per ETF.
        radius = max(v["p95"] for v in study["gaps"][s].values()) / 100
        rows, lookup, series, model = history.historical_inputs(cache, s, index, cal)
        days = minutes = episodes = changed = 0
        for day, record in study["days"].items():
            if record["bell"] != 390 or any(
                record[x]["missing"] for x in history.FUNDS
            ):
                continue
            days += 1
            item = json.loads((history.STUDY / (day[:7] + ".json")).read_bytes())[
                "days"
            ][day][s]
            i = lookup[day]
            _, op, close, div, _ = rows[i]
            prices = history.get_prices(cache, s, day, item, series)
            levels = np.append(prices[history.FIRST - 1 : -1], close)
            context = (rows[i - 126 : i], model, op, div)

            def score(px, context=context):
                return history.score_path(*context, px)

            actual = score(levels)
            if abs(actual[-1] - item["closeScore"]) >= 1e-12:
                raise ValueError("Unreconciled historical close")
            pairs = bands.bounds(score, levels, actual, radius)
            start = datetime.fromisoformat(item["openAt"])
            fund = {"bars": [], "ranges": {}}
            paths = []
            for m, (value, pair) in enumerate(
                zip(actual, pairs, strict=True), history.FIRST
            ):
                crossing = pair[0] < bands.THRESHOLD <= pair[1]
                # Independently published signed 0.1-cent offsets that flip the target.
                if not crossing and any(
                    slot == m and lo <= radius * 1000 and hi >= -radius * 1000
                    for slot, lo, hi in record[s]["grid"]
                ):
                    raise ValueError("Missed known grid crossing")
                if m == record["bell"]:
                    if crossing:
                        print(s, day, "sensitive close", value, pair)
                    continue
                at = (start + m * bands.MINUTE).isoformat()
                fund["bars"].append({"at": at, "score": value})
                fund["ranges"][at] = pair
                paths.append((at, value, *pair))
            minutes += len(paths)
            episodes += len(list(bands.starts(fund)))
            checks = five(paths)
            if not checks:
                raise ValueError("Missing five-minute window")
            changed += int(any(path != checks[0] for path in checks))
        print(
            s,
            days,
            "days",
            minutes,
            "minutes",
            episodes,
            "stretches",
            changed,
            "days with changed confirmations",
        )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cache", type=Path)
    verify(parser.parse_args().cache)
