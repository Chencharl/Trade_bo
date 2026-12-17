# Five minutes below 50%

From December 10, 2026, TradeBo follows two warning rules on SPY and VTI. Both use the same verified opening receipt and frozen model for each fund. The paper account continues to act on its official closing decision. [Open the session monitor](https://chencharl.github.io/Trade_bo/#lab-open) · [Frozen protocol](../research/etf-minute-forward.json)

## The last score and the last price

[December 17 session](https://chencharl.github.io/Trade_bo/?session=2026-12-17#lab-open) · [Original coverage](https://github.com/Chencharl/Trade_bo/blob/0c7a62f6d6665f5d664558a39710720ecc0a18da/session-health.json) · [Replay receipts](https://github.com/Chencharl/Trade_bo/blob/forward-data/minute-coverage/2026-12-17.json)

The 15:59 ET score uses the minute starting at 15:58. The next minute ends at 16:00. It counts toward price coverage only. The daily model uses a separate closing receipt. A market trade timestamped 16:00 cannot stand in for either minute. Early closes move both boundaries with the exchange calendar.

![December 17 local audit preview showing the last live scores at 15:58 and two later receipts per fund](etf-closing.png)

The preview uses the December 17 local recheck. Each audit stores its own retrieval time. “Replay only” in the coverage total counts missed scores. The last price has no score and appears separately.

| December 2026 | SPY timely prices | VTI timely prices | Last eligible score | Bell price                              |
| ------------- | ----------------: | ----------------: | ------------------- | --------------------------------------- |
| 15            |           390/390 |           389/390 | Both timely         | SPY received at 16:00:41 ET, VTI missed |
| 16            |           389/390 |           389/390 | Both timely         | Both missed                             |
| 17            |           388/390 |           388/390 | Both missed         | Both missed                             |

On December 17 the two collectors last received the 15:58 close at 15:58:41 and 15:58:47 ET. Both 15:59 scores arrived in replay at 16:02:37 ET. All five missing bell prices were available in a later check. The older logs cannot establish when Yahoo first served each closed bar. Both collectors used the same default request, kept it after a successful but stale response and stopped trying at second 53.

The [December 15](https://github.com/Chencharl/Trade_bo/actions/runs/49621558874) and [December 16](https://github.com/Chencharl/Trade_bo/actions/runs/49851819614) standby jobs failed during final publication just after the primary published. The timing suggests competing writes. The original errors lack HTTP status. On [December 17](https://github.com/Chencharl/Trade_bo/actions/runs/50106588825) the standby published successfully. The four-minute stall check allowed a shorter gap to pass.

### Closing collection from December 18

The [closing collector](../scripts/etf_closing.py) uses protocol `etf-closing-1`. Only collection and publication change. The five selected dates, 60-second deadline, scoring, warning clock and daily strategy stay fixed. Compare results across the change with that distinction in mind.

- For the last five minute ends, the Mac retries missing receipts at seconds 2, 8, 16, 24, 33, 41, 49, 54 and 58. The standby uses 4, 11, 19, 27, 35, 43, 51, 55 and 58. Requests alternate between two Yahoo hosts and day or time-bounded queries. Both hosts depend on the same feed. Each fund stops on success. Logs retain the query type, timing, feed lag, row presence and outcome. They omit raw responses and credentials.
- The response must contain the correct completed, positive-volume bar and a valid market clock. Arrival at the next minute boundary is late. The standby avoids scheduled shift changes in the last ten minutes. Both writers keep trying through the bell even during a stall.
- If data are missing, a writer can offer timely receipts for the unsealed tail. At most 15 extra seconds are reserved for coordination after the last arrival window. No new market reads qualify. An alternate writer can seal the combined result immediately. A failed final write triggers a fresh read and up to three retries. A sealed prefix stays immutable. The final check names missing minutes and fails even on one gap. The independent review still runs.
- The [audit](../scripts/etf_minute_audit.py) retries missing prices separately. For sessions starting December 15, the first successful late bell read is stored under `bellReplay` with retrieval time and response hash. It cannot enter the price ledger, score list, confirmation timer or order simulation. The [tests](../tests/test_etf_closing.py) cover stale responses, crossed deadlines, partial writers, publication conflicts, early closes and replay isolation. Fresh trading sessions are needed to measure reliability after the change.

## Did later prices change the warning?

Select a date in the [five-session check](https://chencharl.github.io/Trade_bo/#lab-open). The two columns compare the first recorded SPY and VTI minute closes with a later reading from the same Yahoo Finance feed. The count on the left of an arrow uses the original prices. The count on the right uses the later prices. A difference can change the start or confirmation time even when both counts are equal.

![Generated example showing a revised price splitting a warning for SPY](etf-revisions.png)

The [comparison](../scripts/etf_revisions.py) uses its own contract, `etf-revisions-1`. It preserves the existing model, warning thresholds, five-day calendar and execution assumptions. Each row in `revisions/YYYY-MM-DD.json` contains the minute number since 09:30, first price, later price, first score and recomputed score. The later response has its own retrieval time and SHA-256. A missing value is null. The after-close reading is a dated observation and can still change at the provider. A match between two requests to the same source cannot establish exchange accuracy.

- Intraday reviews start after 30 minutes and consider prices at least 15 minutes old. Pull the five-day response and select completed minutes by instrument and session. A request sliced at 09:30 sometimes reported zero opening volume in the December 15 check. Keep positive volume mandatory for both reads.
- The first review from 30 minutes after the closing bell supersedes the intraday view. Failed checks retry and incomplete pairs remain visible. The [Mac archive](../scripts/etf_archive.py) retains successive public readings in SQLite when online. Git history preserves published versions.
- Count a change using unrounded prices. Reproduce original scores with the fund's frozen model state and opening receipt within 1e-12. Score only minutes that had a live score. The maximum difference is 100 times the largest absolute paired score difference. A flip means exactly one score is below 0.5. Equality ends a warning. Compare both warning schedules on identical matched minutes and reset both timers across gaps. A revised price never triggers a notification, changes a trade or fills a live gap.
- Before the opening receipt and at 16:00 a price can still be compared. Those rows have no score. The official daily decision continues to use its separate close receipt. A revised intraday warning is a counterfactual, not a broker instruction.

## Keyless minute check

Select a session in the [five-day study](https://chencharl.github.io/Trade_bo/?session=2026-12-15#lab-open). For each ETF, the first two columns show the original Yahoo minute price and a later reading. The third uses Tencent’s US intraday series. It needs no account or API key. The minute picker starts on a changed confirmation or decision when possible. **Yahoo only** restores the original comparison and its own coverage.

For the current trading date, the browser reads [SPY](https://web.ifzq.gtimg.cn/appstock/app/usMinute/query?code=usSPY) and [VTI](https://web.ifzq.gtimg.cn/appstock/app/usMinute/query?code=usVTI) from Tencent. Requests omit credentials and referrers. The provider can see the network address and requested symbol. No quote file is uploaded. This public endpoint has no guaranteed availability. If it returns another date or cannot be verified, the saved Yahoo comparison remains visible. A second distributor can share upstream trades with Yahoo. Agreement cannot prove exchange accuracy.

**Earlier dates.** The Mac archive saves private daily comparisons in SQLite and in `~/Library/Application Support/TradeBo/minute-service/state/comparisons/TradeBo-Tencent-YYYY-MM-DD.json`. Open [scripts/open-comparison.command](../scripts/open-comparison.command) to read them automatically on loopback, or use **Open private report** on the public page. A selected file stays in browser memory until cleared or the date changes. Reopen it for a newer reading. The public site never receives a copy of the file.

**How to check the result**

- The `etf-tencent-check-1` comparison uses unadjusted USD minute prices as supplied. Match the fund, date, timestamp and cumulative volume. Ignore the 09:30 baseline and any unfinished bar. The 09:31 label denotes the minute ending at 09:31 ET. Verify that volume increased from the adjacent minute. Missing, stale or zero-volume observations cannot start or extend a warning.
- Price checks begin with minutes at least 15 minutes old. Each ETF retains its own opening receipt, dividends, history and the frozen model. [Browser inference](../src/lab/tencent.ts) checks the model hash and reproduces the first scores to within 1e-12. The [Mac collector](../scripts/etf_tencent.py) independently runs the Python calculation. Neither changes forward records, messages or simulated trades.
- Compare prices only where all selected prices exist. Display the number of absolute differences of at least one cent and the largest absolute gap from the first price. The cent count avoids treating small differences in quote precision as full ticks. Always use unrounded inputs for scoring. Score only when the original receipt allowed scoring. If one input is missing, restart all clocks. Each uninterrupted run of six closes below 50% confirms once at its sixth minute. Fewer than six consecutive matched minutes leave the confirmation comparison unavailable. Compare timestamps as well as totals.
- On the Mac, checks run approximately every 15 minutes while awake. The after-close pass begins at 16:30 ET and partial results retry hourly during the archive window. An offline day can leave a gap because the feed rolls to the next session. The GitHub standby retains the original study. For a private summary, run `git fetch origin forward-data` and `node --import tsx scripts/audit-sources.mjs 2026-12-15`. The summary prints counts and times without exporting prices or credentials.

Install the [Mac collector](#collection-and-recovery), then run `npm ci && npm run build` for the optional local viewer. On an existing installation, `python3 scripts/install_etf_service.py --archive-only` updates the comparison process without restarting minute collection. The public view works without this setup.

## Optional Alpaca SIP check

The optional `etf-sip-check-1` report uses [Alpaca’s historical stock bars](https://docs.alpaca.markets/us/reference/stockbars). The [free historical tier](https://docs.alpaca.markets/us/docs/market-data-faq) requires a delay of at least 15 minutes. The client waits 16 minutes, requests raw SIP bars, and converts each start timestamp to its minute end. Use a dedicated Paper account only. To opt in, run `"$HOME/Library/Application Support/TradeBo/minute-service/venv/bin/python" scripts/etf_sip.py --setup` in a private terminal. The hidden prompts verify access for both funds before storing the credentials in macOS Keychain. The client uses HTTPS headers and refuses redirects. [Redistribution is restricted](https://alpaca.markets/support/redistribute-alpaca-api). Load the resulting `TradeBo-SIP-YYYY-MM-DD.json` locally to switch the third column. No credential belongs in a chat, web page or Git repository.

![Generated example with an optional SIP report. Confirmation shifts by one minute.](etf-sip.png)

## Collection and recovery

The [independent service](../scripts/etf_service.py) records each fund in a private [SQLite database](../scripts/etf_store.py). The direct observations, accepted public records and later checks are separate. WAL transactions protect restarts. A duplicate is idempotent and a conflicting value or shorter prefix is rejected. The collectors require no inbound port. The optional private viewer listens on loopback only.

The Mac is the primary publisher. The hosted job samples independently so that a sleeping laptop does not force the next worker to reconstruct a live observation from history. Outside the closing batch, both collectors try at seconds 8, 24, 41 and 53 when needed. Each checks the same exchange calendar and waits for a verified opening receipt before scoring. The primary publishes complete five-minute batches. From second 41 the backup can publish an overdue batch. A new warning, shift handoff, or the bell can force an earlier checkpoint. The hosted worker handles delivery and deduplication. Every checkpoint checks the previous Git blob, preserves the accepted prefix and records the source and time range in `batches`. On December 15, rows before the first batch came from the original hosted collector. They remain in the study.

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

## Opening delay and audit recovery

**December 14 opening.** The 20-minute source delay made 09:50 ET the first eligible collection time. No earlier scheduled ledger run was recorded that morning. The [first ledger run](https://github.com/Chencharl/Trade_bo/actions/runs/49330389515) started via dispatch at 11:06:33 ET. Both collection steps took about a second. SPY was recorded 19 seconds after dispatch and VTI 25 seconds after dispatch. The first 231 minutes of price coverage were lost, including 96 before the official receipt. The 135 missing eligible warning minutes are a subset of those 231.

UTC start times cover Eastern standard and daylight time. The XNYS calendar allows the worker to prepare from an hour before the session. Price collection starts at the open and includes the last minute on shortened days too. At 09:50 ET a background task requests the ledger directly, with four-minute retries while receipts are missing. UTC fallback triggers and independent checks do not require a personal computer to be awake. GitHub scheduling and the data source can still be delayed. Off-hours checks skip the collection step. The writer uses a [separate retry schedule](#closing-collection-from-december-18) for the closing batch. After the opening grace period a stalled pair fails the worker. A single stalled feed keeps retrying while the other continues.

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
