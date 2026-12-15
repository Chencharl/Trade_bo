"""Keep both five-minute snapshot feeds independent, with one publication per window."""

import os
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor


def sample(symbol):
    def step(name, *args):
        return subprocess.run(
            [
                sys.executable,
                f"scripts/{name}.py",
                ".forward-data",
                "--symbol",
                symbol,
                *args,
            ]
        ).returncode

    first = step("etf_intraday", "--slot", os.environ.get("RETRY_SLOT", ""))
    audit = step("etf_sampling")
    replay = 0 if audit else step("etf_replay", "--publish")
    return first or audit or replay


if __name__ == "__main__":
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(sample, ("SPY", "VTI")))
    if any(results):
        raise SystemExit(1)
