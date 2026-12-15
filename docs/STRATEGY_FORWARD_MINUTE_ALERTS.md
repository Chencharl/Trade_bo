# Five minutes below 50%

From December 10, 2026, TradeBo follows two warning rules on SPY and VTI. Both use the same verified opening receipt and frozen model for each fund. The paper account continues to act on its official closing decision. [Open the session monitor](https://chencharl.github.io/Trade_bo/#lab-open) · [Frozen protocol](../research/etf-minute-forward.json)

## Did later prices change the warning?

Select a date in the [five-session check](https://chencharl.github.io/Trade_bo/#lab-open). The two columns compare the first recorded SPY and VTI minute closes with a later reading from the same Yahoo Finance feed. The count on the left of an arrow uses the original prices. The count on the right uses the later prices. A difference can change the start or confirmation time even when both counts are equal.

![Generated example showing a revised price splitting a warning for SPY](etf-revisions.png)

The [comparison](../scripts/etf_revisions.py) uses its own contract, `etf-revisions-1`. It preserves the existing model, warning thresholds, five-day calendar and execution assumptions. Each row in `revisions/YYYY-MM-DD.json` contains the minute number since 09:30, first price, later price, first score and recomputed score. The later response has its own retrieval time and SHA-256. A missing value is null. The after-close reading is a dated observation and can still change at the provider. A match between two requests to the same source cannot establish exchange accuracy.

- Intraday reviews start after 30 minutes and consider prices at least 15 minutes old. Pull the five-day response and select completed minutes by instrument and session. A request sliced at 09:30 sometimes reported zero opening volume in the December 15 check. Keep positive volume mandatory for both reads.
- The first review from 30 minutes after the closing bell supersedes the intraday view. Failed checks retry and incomplete pairs remain visible. The [Mac archive](../scripts/etf_archive.py) retains successive public readings in SQLite when online. Git history preserves published versions.
- Count a change using unrounded prices. Reproduce original scores with the fund's frozen model state and opening receipt within 1e-12. Score only minutes that had a live score. The maximum difference is 100 times the largest absolute paired score difference. A flip means exactly one score is below 0.5. Equality ends a warning. Compare both warning schedules on identical matched minutes and reset both timers across gaps. A revised price never triggers a notification, changes a trade or fills a live gap.
- Before the opening receipt and at 16:00 a price can still be compared. Those rows have no score. The official daily decision continues to use its separate close receipt. A revised intraday warning is a counterfactual, not a broker instruction.

## Collection and recovery

The [independent service](../scripts/etf_service.py) records each fund in a private [SQLite database](../scripts/etf_store.py). The direct observations, accepted public records and later checks are separate. WAL transactions protect restarts. A duplicate is idempotent and a conflicting value or shorter prefix is rejected. No inbound server port, database upload or token in the page is needed.

The Mac is the primary publisher. The hosted job samples independently so that a sleeping laptop does not force the next worker to reconstruct a live observation from history. Both collectors try at seconds 8, 24, 41 and 53 when needed. Each checks the same exchange calendar and waits for a verified opening receipt before scoring. The primary publishes complete five-minute batches. At second 41 the backup can publish an overdue batch. A new warning, shift handoff, or the bell can force an earlier checkpoint. The hosted worker handles delivery and deduplication. Every checkpoint checks the previous Git blob, preserves the accepted prefix and records the source and time range in `batches`. On December 15, rows before the first batch came from the original hosted collector. They remain in the study.

The public minute log can trail acquisition by one batch. Health checks wait for publication through a minute or a maximum of seven minutes from its close. The last checkpoint can finalize from 16:02 ET. A missing final batch gets a short grace period. The older five-minute observations and the audit each publish their own group of files atomically. Market-data availability, laptop connectivity, runner scheduling and publication can still fail. The backup has a temporary SQLite database, so a simultaneous loss of both workers before publication can leave a real gap.

To install the primary on a signed-in Mac with repository write access, a configured GitHub CLI and uv, run `python3 scripts/install_etf_service.py` from a committed checkout. The installer copies tracked Python sources and the frozen inputs to the user's Application Support folder, verifies hashes and registers two launch agents. Rerun it after updating code. Check `com.tradebo.minute-service` and `com.tradebo.minute-archive` with launchctl. To run without publishing or sending alerts, use `python scripts/etf_service.py /private/state/directory --role shadow` during regular hours in the forward environment. Use `python scripts/etf_revisions.py /path/to/disposable/forward-data --db /private/state/directory/test.sqlite` for a read-only source check against an existing ledger. Keep databases outside the repository.

## Phase 1 · Five full sessions

[Open the comparison](https://chencharl.github.io/Trade_bo/#lab-open) · [Fixed dates and thresholds](../research/etf-session-health.json) · [Published reviews](https://github.com/Chencharl/Trade_bo/blob/forward-data/session-health.json)

The first test asks if each fund has usable data throughout the trading day. December 14 is an incident reference. The five observations are December 15, 16, 17, 18 and 21, 2026. These are the next five full sessions on the [NYSE calendar](https://www.nyse.com/trade/hours-calendars). A failed day stays in the sample. A missing report remains overdue. The counter shows completed reviews and separately counts days when both funds passed.

![December 14 incident and five scheduled sessions in the live-data check](etf-session-health.png)

**Prices.** The 390 one-minute intervals run from 09:30–09:31 through 15:59–16:00 ET. For each fund, divide timely, positive-volume closes by minutes due. The clock advances with exchange time even if the collector starts late. Allow less than 60 seconds for arrival. The publication grace period is separate. Each strip places missing intervals in red, timely ones in blue and future minutes in gray. Count any loss at the start or end. Ties for longest gap use the earliest interval. Later downloads cannot change a missed minute.

**Latency.** Measure the seconds between each minute end and its receipt by the collector. Report the median and the ascending observation at rank ceil(0.95 × timely count). Show a dash when there are no timely observations. These delays exclude page refresh time. A day with fast arrivals can still have major gaps.

**Scoring.** A price before the collector sees the opening receipt, or at the closing bell, is stored without a score. These prices count toward availability only. The warning denominator starts at the first eligible boundary after the official receipt and ends one minute before the bell. Missing minutes continue to reset the five-minute rule.

**Close review.** The [health check](../scripts/etf_session_health.py) publishes the `etf-session-health-1` snapshot on the data branch. At 16:02 ET the completed session can be finalized. The writer requests a review after its last collection window. Intraday checks and separate UTC schedules can recover missed reports. The five-day sample stops after the fifth final report. Live collection continues. One owner-assigned closing issue covers both funds if any scheduled price or eligible score is missing, a receipt is absent or later than 10:00 ET, or P95 is at least 30 seconds. These are operational thresholds chosen for this trial. A failed notification is retried without changing the final measurements.

To reproduce the review, use a disposable checkout of `forward-data` and run `python scripts/etf_session_health.py /path/to/copy`. The default writes only to that copy. The hosted job explicitly enables publication. Tests use generated minutes to cover gaps, holidays, shortened days, stale receipts, duplicate timestamps, message retries and the five-day stop.

![Intraday coverage for SPY and VTI on December 14 at 13:35 ET, using a local snapshot of public receipts and minute replay](etf-minute-coverage.png)

## Warning coverage after the receipt

The blue intervals arrived on time. Amber shows prices recovered later. Red marks remaining gaps. Gray precedes the official receipt, and the pale area is still pending. Expand a fund to compare the scheduled close, arrival time, delay and separate replay price and score. Times are Eastern. A blank delay means no live observation.

**Warning coverage** divides timely minute closes by eligible minutes due. Start at the first minute boundary at or after the official opening receipt, even when the collector starts late. The first possible close is 09:31 ET and the last is one minute before the exchange bell. Count the current minute once received or its 60-second window expires. The browser clock keeps advancing when the writer stops. The audit respects the published batch boundary and advances past a stale writer after the grace period. It checks the current day and preceding six calendar days. A missing opening receipt leaves the denominator unknown.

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

**December 14 opening.** The 20-minute source delay made 09:50 ET the first eligible collection time. No earlier scheduled ledger run was recorded that morning. The [first ledger run](https://github.com/Chencharl/Trade_bo/actions/runs/49330389515) started via dispatch at 11:06:33 ET. Both collection steps took about a second. SPY was recorded 19 seconds after dispatch and VTI 25 seconds after dispatch. The first 231 minutes of price coverage were lost, including 96 before the official receipt. The 135 missing eligible warning minutes are a subset of those 231.

UTC start times cover Eastern standard and daylight time. The XNYS calendar allows the worker to prepare from an hour before the session. Price collection starts at the open and includes the last minute on shortened days too. At 09:50 ET a background task requests the ledger directly, with four-minute retries while receipts are missing. UTC fallback triggers and independent checks do not require a personal computer to be awake. GitHub scheduling and the data source can still be delayed. Off-hours checks skip the collection step. The writer retries missing bars at seconds 8, 24, 41 and 53 as time allows. After the opening grace period a stalled pair fails the worker. A single stalled feed keeps retrying while the other continues.

The [independent audit](../.github/workflows/etf-minute-audit.yml) runs as a required job alongside the [five-minute monitor](../.github/workflows/etf-intraday.yml). It also listens for completed daily ledger and minute worker runs and has its own UTC schedule. On December 14 the [13:47 ET monitor](https://github.com/Chencharl/Trade_bo/actions/runs/49364595031) completed without an observable follow-up audit. Calling the audit directly removes that dependency. It checks for an active worker, retries late opening jobs, and reports overdue receipts or three consecutive missing due minutes as a failed same-day health check. A GitHub issue assigned to the owner tracks gaps for both funds that day. Updates reuse that issue. The [recovery script](../scripts/etf_minute_audit.py) writes only to `minute-coverage/YYYY-MM-DD.json` on the data branch. It preserves observed retrieval times and source hashes. Unavailable bars stay blank. A later timely receipt always takes precedence. Historical replay cannot restore lost forward evidence.

For a read-only check against a disposable copy of the data branch, run `python scripts/etf_minute_audit.py /path/to/copy`. It downloads missing bars into the copy. Only the hosted workflow passes `--publish` for GitHub writes and dispatches.

## Warning rules

![Illustrative session using generated minute closes and paper receipts](etf-forward-minute-alerts.png)

**What starts the clock?** The first eligible minute close scoring strictly below 50% starts one episode and qualifies for the immediate alert. Six consecutive low closes spanning five elapsed minutes qualify for a second alert. A score of exactly 50% or above ends that episode. A later low starts another. A missing minute ends the observed stretch with its recovery unknown. A subsequent low starts a fresh timer. The last eligible minute ends one minute before the exchange close.

**Which prices qualify?** Each collector polls the two funds concurrently. A minute must close after the fund's opening receipt is available to the collector. The feed must identify the fund, confirm regular-session time has reached the bar end and report trades in that minute. A completed bar must arrive before the next minute boundary and before the closing bell. Retries within that window can obtain it. Later downloads, trade ticks and historical replays cannot start or extend these timers. Each accepted close records price, full-precision score, bar time, observation time and a digest of its source response.

**What does the percentage mean?** The signed price change is the confirmation price divided by that episode's first low price, minus one. The displayed clock uses New York time. The session table pairs the immediate and five-minute observations on one row, alongside the first observed recovery. Missing minutes are counted only after the receipt gate and after the collection window expires.

**How does delivery work?** The hosted session follows the NYSE calendar, including holidays, early closes and daylight saving. One hosted backup runs at a time in bounded shifts. The independent coverage check can request a missing worker and queue its replacement. Each dated snapshot is published to the data branch before an owner-assigned GitHub issue is sent. The issue's actual creation time is recorded separately. A retry can adopt an existing issue even if the writer stopped before saving its receipt. GitHub scheduling, market data and notification delivery can introduce delays. Closed issues still count as delivered. [Collector workflow](../.github/workflows/etf-minute-forward.yml) · [GitHub schedule behavior](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)

**How is the outcome checked?** The daily ledger links the official closing decision to the next eligible opening. At the open, the matched model account checks the side and quantity, opening price with two basis points of slippage, one basis point of commission, and resulting shares. A verified no-trade differs from a pending opening or a missed closing signal. Sessions with an intraday warning receive a closing review and a separate opening check, including when the model held throughout. A delayed receipt keeps its actual timestamp. [Closing and opening checks](../scripts/etf_forward_checks.py)

The forward contract is `etf-minute-forward-1`. The [December historical comparison](STRATEGY_MINUTE_WAITS.md) motivated the five-minute wait. New-session counters begin empty. To run the isolated collector and reconciliation tests, use the repository's Python environment and run `python -m unittest discover -s tests -p test_etf_minute_forward.py`.
