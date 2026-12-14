# Five minutes below 50%

From December 10, 2026, TradeBo follows two warning rules on SPY and VTI. Both use the same verified opening receipt and frozen model for each fund. The paper account continues to act on its official closing decision. [Open the session monitor](https://chencharl.github.io/Trade_bo/#lab-open) · [Frozen protocol](../research/etf-minute-forward.json)

![Intraday coverage for SPY and VTI on December 14 at 13:35 ET, using a local snapshot of public receipts and minute replay](etf-minute-coverage.png)

## Read coverage first

The blue intervals arrived on time. Amber shows prices recovered later. Red marks remaining gaps. Gray precedes the official receipt, and the pale area is still pending. Expand a fund to compare the scheduled close, arrival time, delay and separate replay price and score. Times are Eastern. A blank delay means no live observation.

**Live coverage** divides timely minute closes by eligible minutes due. Start at the first minute boundary at or after the official opening receipt, even when the collector starts late. The first possible close is 09:31 ET and the last is one minute before the exchange bell. Count the current minute once received or its 60-second window expires. The browser clock keeps advancing when the writer stops. The independent audit waits one further minute for publication. It checks the current day and preceding six calendar days. A missing opening receipt leaves the denominator unknown.

**Delay** is observation time minus bar close, in seconds. The 95th percentile is the value at rank ceil(0.95 × timely count), ascending. Network and page refresh time can make the display older. Neither delay nor coverage includes replay. The coverage contract is `etf-minute-coverage-1`. It leaves the [forward protocol](../research/etf-minute-forward.json) unchanged.

## December 2026 incident

| Session ET                                                                  | Opening receipts SPY / VTI | Timely observations                                   | Replay                                     |
| --------------------------------------------------------------------------- | -------------------------- | ----------------------------------------------------- | ------------------------------------------ |
| [Dec 10](https://chencharl.github.io/Trade_bo/?session=2026-12-10#lab-open) | 09:56:35 / 09:56:36        | 0 of 363 each                                         | 363 each                                   |
| [Dec 11](https://chencharl.github.io/Trade_bo/?session=2026-12-11#lab-open) | 09:56:11 / 09:56:08        | 0 of 363 each                                         | 363 each                                   |
| [Dec 14](https://chencharl.github.io/Trade_bo/?session=2026-12-14#lab-open) | 11:06:52 / 11:06:58        | First timely closes at 13:22:00, received at 13:22:08 | 135 minutes due before the first live pair |

The [December 10 run](https://github.com/Chencharl/Trade_bo/actions/runs/48515224516) started at 04:30 ET. The [first](https://github.com/Chencharl/Trade_bo/actions/runs/48734230889) and [second](https://github.com/Chencharl/Trade_bo/actions/runs/48767929718) December 11 runs started at 02:11 and 05:53 ET. The former script registered a date and exited successfully before its polling window. A later run could mark the day finished with zero bars. The five-minute check only inspected its own windows. No Monday writer had started by 13:20 ET. A [manual start](https://github.com/Chencharl/Trade_bo/actions/runs/49359067440) restored the live stream. The logs do not establish why the scheduled events were missing.

The review used the public opening and minute ledgers and positive-volume Yahoo Finance one-minute closes. An isolated live check matched both funds' published prices and model scores at 13:38, 13:39 and 13:40 ET on December 14. An audit through 13:42 ET found 21 timely minutes and 135 recovered minutes per fund. The screenshot above captures an earlier partial replay.

## Collection and recovery

UTC start times cover Eastern standard and daylight time. The XNYS session calendar gates polling from 20 minutes before opening until the actual close, including early closes. Off-hours checks skip the collection step. The writer retries missing bars at seconds 8, 24, 41 and 53 as time allows. After the opening grace period a stalled pair fails the worker. A single stalled feed keeps retrying while the other continues.

The [independent audit](../.github/workflows/etf-minute-audit.yml) runs as a required job alongside the [five-minute monitor](../.github/workflows/etf-intraday.yml). It also listens for completed daily ledger and minute worker runs and has its own UTC schedule. On December 14 the [13:47 ET monitor](https://github.com/Chencharl/Trade_bo/actions/runs/49364595031) completed without an observable follow-up audit. Calling the audit directly removes that dependency. It checks for an active worker, retries late opening jobs, and reports overdue receipts or three consecutive missing due minutes as a failed same-day health check. A GitHub issue assigned to the owner tracks gaps for both funds that day. Updates reuse that issue. The [recovery script](../scripts/etf_minute_audit.py) writes only to `minute-coverage/YYYY-MM-DD.json` on the data branch. It preserves observed retrieval times and source hashes. Unavailable bars stay blank. A later timely receipt always takes precedence. Historical replay cannot restore lost forward evidence.

For a read-only check against a disposable copy of the data branch, run `python scripts/etf_minute_audit.py /path/to/copy`. It downloads missing bars into the copy. Only the hosted workflow passes `--publish` for GitHub writes and dispatches.

## Warning rules

![Illustrative session using generated minute closes and paper receipts](etf-forward-minute-alerts.png)

**What starts the clock?** The first eligible minute close scoring strictly below 50% starts one episode and qualifies for the immediate alert. Six consecutive low closes spanning five elapsed minutes qualify for a second alert. A score of exactly 50% or above ends that episode. A later low starts another. A missing minute ends the observed stretch with its recovery unknown. A subsequent low starts a fresh timer. The last eligible minute ends one minute before the exchange close.

**Which prices qualify?** On a hosted runner both funds poll concurrently. A minute must close after the fund's opening receipt is available to the collector. The feed must identify the fund, confirm regular-session time has reached the bar end and report trades in that minute. A completed bar must arrive before the next minute boundary and before the closing bell. Retries within that window can obtain it. Later downloads, trade ticks and historical replays cannot start or extend these timers. Each accepted close records price, full-precision score, bar time, observation time and a digest of its source response.

**What does the percentage mean?** The signed price change is the confirmation price divided by that episode's first low price, minus one. The displayed clock uses New York time. The session table pairs the immediate and five-minute observations on one row, alongside the first observed recovery. Missing minutes are counted only after the receipt gate and after the collection window expires.

**How does delivery work?** The hosted session follows the NYSE calendar, including holidays, early closes and daylight saving. A single writer runs in bounded shifts. The independent coverage check can request a missing worker and queue its replacement. Each dated snapshot is published to the data branch before an owner-assigned GitHub issue is sent. The issue's actual creation time is recorded separately. A retry can adopt an existing issue even if the writer stopped before saving its receipt. GitHub scheduling, market data and notification delivery can introduce delays. Closed issues still count as delivered. [Collector workflow](../.github/workflows/etf-minute-forward.yml) · [GitHub schedule behavior](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)

**How is the outcome checked?** The daily ledger links the official closing decision to the next eligible opening. At the open, the matched model account checks the side and quantity, opening price with two basis points of slippage, one basis point of commission, and resulting shares. A verified no-trade differs from a pending opening or a missed closing signal. Sessions with an intraday warning receive a closing review and a separate opening check, including when the model held throughout. A delayed receipt keeps its actual timestamp. [Closing and opening checks](../scripts/etf_forward_checks.py)

The forward contract is `etf-minute-forward-1`. The [December historical comparison](STRATEGY_MINUTE_WAITS.md) motivated the five-minute wait. New-session counters begin empty. To run the isolated collector and reconciliation tests, use the repository's Python environment and run `python -m unittest discover -s tests -p test_etf_minute_forward.py`.
