"""Verify archived prices, signed confirmation changes, and scalar scores at event boundaries."""

import argparse
import json
import math
import statistics
import bisect
import hashlib
from pathlib import Path
from datetime import datetime, timezone
import numpy as np
import pandas as pd


def scalar(model, features):
    z = [(a - b) / c for a, b, c in zip(features, model["mean"], model["scale"])]
    for i, (w, b) in enumerate(zip(model["weights"], model["bias"])):
        z = [
            math.fsum(p * q for p, q in zip(z, column)) + intercept
            for column, intercept in zip(zip(*w), b)
        ]
        if i < 2:
            z = [max(x, 0) for x in z]
    return 1 / (1 + math.exp(-z[0]))


def verify(folder, out):
    model = json.loads(
        (
            Path(__file__).resolve().parents[1] / "public/research/spy-model.json"
        ).read_bytes()
    )["model"]
    months = [
        json.loads(p.read_bytes())["days"] for p in sorted(out.glob("????-??.json"))
    ]
    for sym in ("SPY", "VTI"):
        frame = pd.read_parquet(
            folder / (sym + ".parquet"), columns=["ts", "close", "volume"]
        )
        points = frame[frame.volume > 0].set_index("ts").close
        points.index = points.index.as_unit("ns")
        daily = json.loads((folder / (sym + "-daily.json")).read_bytes())["chart"][
            "result"
        ][0]
        days = (
            pd.to_datetime(daily["timestamp"], unit="s", utc=True)
            .strftime("%Y-%m-%d")
            .tolist()
        )
        quotes = daily["indicators"]["quote"][0]
        div = {
            datetime.fromtimestamp(d["date"], tz=timezone.utc)
            .date()
            .isoformat(): d["amount"]
            for d in daily["events"]["dividends"].values()
        }
        ret = [0] + [
            (cl + div.get(d, 0)) / p - 1
            for cl, p, d in zip(quotes["close"][1:], quotes["close"], days[1:])
        ]
        total = np.cumprod(1 + np.array(ret))
        checks = hits = bars = 0
        for entries in months:
            for day, pair in entries.items():
                r = pair[sym]
                n = len(r["scores"])
                if r["source"] is None:
                    continue
                grid = pd.date_range(
                    r["openAt"], r["closeAt"], freq="min", inclusive="left"
                )
                if r["source"] == "archive":
                    prices = points.loc[grid[0] : grid[-1]].reindex(grid).to_numpy()
                else:
                    c = json.loads((folder / f"{sym}-{day}.json").read_bytes())[
                        "chart"
                    ]["result"][0]
                    prices = (
                        pd.Series(
                            c["indicators"]["quote"][0]["close"],
                            index=pd.to_datetime(c["timestamp"], unit="s", utc=True),
                        )
                        .reindex(grid)
                        .to_numpy(float)
                    )
                assert [v is not None for v in r["scores"]] == np.isfinite(
                    prices
                ).tolist()
                bars += int(np.isfinite(prices).sum())
                assert (
                    hashlib.sha256(
                        np.asarray(prices, dtype="<f8").tobytes()
                    ).hexdigest()
                    == r["priceHash"]
                )
                for event in r["events"]:
                    for wait, move in zip((0, 5, 10, 15), event["moves"]):
                        if move is not None:
                            assert (
                                abs(
                                    (
                                        prices[event["first"] + wait]
                                        - prices[event["first"]]
                                    )
                                    / prices[event["first"]]
                                    - move
                                )
                                < 1e-12
                            )
                            hits += 1
                if r["receipt"]:
                    continue
                # One historical minute at each end and every event boundary; scalar inference independent of the matrix implementation.
                boundaries = {0, n - 1}
                for e in r["events"]:
                    boundaries.update([e["first"], e["last"], e["recovery"]])
                i = bisect.bisect_left(days, day)
                prev = quotes["close"][i - 1]
                op = quotes["open"][i]
                dist = div.get(day, 0)
                for k in boundaries:
                    if k is None or not math.isfinite(prices[k]):
                        continue
                    v = (prices[k] + dist) / prev - 1
                    features = [
                        total[i - 1] * (1 + v) / total[i - j] - 1
                        for j in (1, 5, 21, 63, 126)
                    ] + [
                        statistics.stdev(ret[i - 20 : i] + [v]),
                        (op + dist) / prev - 1,
                        prices[k] / op - 1,
                    ]
                    score = scalar(model, features)
                    assert abs(score - r["scores"][k] / 1e6) < 1.00001e-6 and (
                        score < 0.5
                    ) == (r["scores"][k] < 500000)
                    checks += 1
        print(
            sym,
            "prices",
            bars,
            "signed confirmation changes",
            hits,
            "scalar scores",
            checks,
        )


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("cache", type=Path)
    p.add_argument(
        "--output",
        type=Path,
        default=Path(__file__).resolve().parents[1] / "public/research/minute-waits",
    )
    a = p.parse_args()
    verify(a.cache, a.output)
