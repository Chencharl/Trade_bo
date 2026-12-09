# ETF model stress test

[Open the December 4 study](https://chencharl.github.io/Trade_bo/?asof=2026-12-04#lab-stress) or [use the latest paired close](https://chencharl.github.io/Trade_bo/#lab-stress).

Choose a historical sell-off to see the first closing signal and the simulated sale at the following opening. Change the position value to express the result in dollars for each ETF. “Try my own moves” lets you enter an opening gap, an open-to-close change, and a separate overnight move before the sale. Only the first two affect the closing score.

![Closing scores, the 50% threshold and the next opening sale for both ETFs in the March 2020 replay.](etf-stress.png)

## December 7 opening scenario

The starting close was Friday, December 4, 2026. The frozen model scored SPY at 68.10% and VTI at 67.89%. Holding the intraday price flat, the first opening drops to produce a score below 50% were 2.66% and 2.62%, respectively. With a flat opening, neither ETF crossed the cutoff on any sampled intraday decline through 10%. These results depend on the starting features and the shape of the move.

| Historical path                         | First simulated close below 50% | Simulated sale | SPY net P&L | VTI net P&L |
| --------------------------------------- | ------------------------------- | -------------- | ----------: | ----------: |
| March 9–13, 2020, opening gap           | Dec 7                           | Dec 8 open     |    −$433.85 |    −$417.25 |
| February 5–9, 2018, intraday sell-off   | Dec 8                           | Dec 9 open     |    −$255.24 |    −$248.50 |
| October 6–10, 2008, five falling closes | Dec 11                          | Dec 14 open    |  −$1,495.21 |  −$1,419.94 |

Each figure assumes $10,000 already invested in that ETF at the December 4 close. A gap after the signal can recover some of the loss or deepen it before the order fills. These are three chosen examples. They do not estimate crash frequencies or validate protection in a future decline.

## Historical inputs

The windows were chosen to illustrate different paths before evaluating their scores. For each fund and window, the extractor reads seven consecutive New York trading sessions from the same Yahoo Finance chart feed used by the collector. The previous close supplies the base, five full sessions supply signals, and a sixth opening permits a sale following the fifth close. The extractor checks the symbol, currency, time zone, calendar, positive prices, and absence of dividends and splits. The two ETFs retain their own gap and intraday returns on the same source dates. The study stores return ratios and a SHA-256 digest of the dated open/close input for each window. [SPY historical prices](https://finance.yahoo.com/quote/SPY/history/) · [VTI historical prices](https://finance.yahoo.com/quote/VTI/history/) · [Derived paths and digests](../research/etf-stress-paths.json)

## Calculation contract

The version is `etf-stress-1`. Every scenario starts from one common recorded ETF close, the hash-checked model and that ETF's historical seed. The eight inputs and frozen weights are identical to forward inference. For each hypothetical session, opening value equals the preceding close times one plus the historical gap. Closing value equals that opening times one plus the historical open-to-close return. These paths assume zero distributions over the simulated horizon. Only data available through each simulated close enter its score. Later observations can affect its sale price, never the earlier signal.

A score strictly below 0.5 schedules a sale. Equality keeps the model invested. The replay follows the **first exit** of an ETF position already held at the anchor and carried into the next session. Subsequent chart points are model scores on the price path. A starting cash position, an order already pending at the anchor, or a path without a crossing has no first-exit sale P&L. A missed anchor signal has no projection. The forward ledgers and actual alerts receive no simulated data from this study.

With initial close P, first signal close C, following open O and starting position V, quantity is V/P. The fill is O × 0.9998 and commission is 0.0001 times fill value. Net P&L is quantity × (O × 0.9998 × 0.9999 − P). The components are quantity × (C − P) through the signal, quantity × (O − C) while waiting, less slippage and commission. An existing position has no new entry cost in this interval.

The custom grid recomputes all eight daily features at every pair of opening and intraday moves from −10% to +5%, spaced by 0.25 percentage points. Grid scores use integer millionths rounded down to preserve the cutoff decision. The two one-leg cutoffs separately scan 0 to −10% in 0.01-point steps. They report the first sampled score below 50% without assuming that larger declines always lower the score. The third slider changes the following opening and fill P&L only.

## Reproduce the dated results

Run from the repository root with the pinned forward dependencies installed. The first command pair checks the source-derived return paths. The second uses the exact public receipt revision that supplied the December 4 inputs. Numerical differences in floating-point libraries can affect the last decimal of a score.

```bash
python scripts/etf_stress.py --extract-paths --output /tmp/tradebo-paths.json
cmp /tmp/tradebo-paths.json research/etf-stress-paths.json
git fetch origin forward-data
mkdir -p /tmp/tradebo-stress-ledgers
git archive e2c1051cb8d828234a2de68671fab7af1027ec1a ledger.json vti.json | tar -x -C /tmp/tradebo-stress-ledgers
python scripts/etf_stress.py /tmp/tradebo-stress-ledgers --output /tmp/tradebo-stress.json
```

The dated report ships with the site. After each new common close, GitHub Actions rebuilds the latest report from the two verified ledgers. The following six trading sessions use the exchange calendar, including holidays and early closes. If only one receipt has arrived, the latest common snapshot keeps its original date. [Dated report](../public/research/etf-stress-2026-12-04.json) · [Latest published snapshot](https://github.com/Chencharl/Trade_bo/blob/forward-data/stress.json)

## Recorded opening monitor

[Open the monitor](https://chencharl.github.io/Trade_bo/#lab-open) or [follow the December 7 session](https://chencharl.github.io/Trade_bo/?session=2026-12-07#lab-open). Each fund updates from its own verified trading receipts. A pending session contains its exchange dates and previous close. Once the collector records the regular-session opening, the page fills in the observed open and its unrounded price gap. The collector waits at least 20 minutes and the first scheduled regular opening check is 09:53 New York time. Early closes and holidays follow XNYS.

The calculation version is `etf-observed-open-1`. With previous closing level P, actual opening level O, candidate closing level C and ex-date distribution D, the daily total return is (C + D) / P − 1, the model overnight feature is (O + D) / P − 1, and intraday return is C / O − 1. The displayed price gap is O / P − 1. The frozen model uses the preceding return history plus that candidate close. The scan starts at the exact opening price and tests every lower whole-cent close through a 20% decline. It reports the first score strictly below 50%, its price and the preceding sampled score. The response can be nonmonotonic. If the score is already below 50% at the opening price, a flat close qualifies. An empty range states how far the scan reached.

The updater preserves the opening calculation and preparation time as later receipts arrive. The page labels a reconstruction prepared after the session closed. At the close, it evaluates the opening conditions at the exact recorded close, compares the score and target to the official receipt within 1e−10, and displays mismatches or a missed signal. Only a recorded target change triggers the existing owner-assigned GitHub alert. Signal and fill times are displayed in Eastern time.

A model sale belongs to the signal day and also appears on the following opening day. The matched account sells its actual paper shares at the observed opening price less 2 bp and pays 1 bp commission on fill value. The position result sums daily marked net gains and losses from entry through the signal close, then adds the final overnight move and ex-date entitlement less the sale costs. It includes entry costs and any interim reinvestment. The receipt also gives the result since the signal close and since the preceding close. A receipt delayed for one fund leaves the other fund available.

![December 4 closing-score reconciliation from each ETF’s actual opening print.](etf-observed-open.png)

## Intraday warnings

From December 7, 2026, open the [session monitor](https://chencharl.github.io/Trade_bo/#lab-open) to compare the latest regular-session SPY and VTI prices. The quote time tells you when the price was observed in the market. The collection time tells you when TradeBo retrieved it. Both use New York time. The browser checks for a new published sample every minute.

The collector is scheduled for 09:32 ET and every five minutes thereafter through 15:57 ET on regular trading days. XNYS supplies the actual opening and closing bells, including holidays and half days. GitHub Actions or the feed can run late. A quote over ten minutes old is flagged on screen. New live warnings require a fresh quote in the collection window. The five-minute collection record below defines its freshness rule. Before the verified opening receipt arrives, a price can appear with the score pending.

The intraday observation contract is `etf-intraday-2`. Each fund uses its own verified opening, ex-date distribution, prior daily history and frozen weights. Substitute the sampled price for today's close and evaluate the same eight features. Starting at that price, test each lower whole cent through a 20% decline and report the first score strictly below 0.5. Exactly 0.5 stays invested. If the current score qualifies, the additional drop is zero. If the scan finds no qualifying price, show its lower bound. The price threshold is conditional on that session’s opening and history.

Each successful poll saves its collection time, the latest provider quote time and price, a source digest, the available opening receipt time, and all new observations examined in that poll. These observations come from completed regular-session minute closes and the latest timestamped trade. Two different prices can occur at a minute boundary. Both retain their source order. A poll that repeats an old quote remains in the record with no new plotted point. An unavailable quote creates no price. Scores are eligible only with a verified opening already available and a sufficiently fresh feed. A later poll leaves previously unscored prices unscored.

The chart spans the exchange opening and closing bells. Each price panel has its own dollar scale. The score scale is 0–100% for both funds. A missing five-minute collection bucket, a poll or quote gap longer than 7½ minutes, or a late first poll starts a new segment at its newest quote. Later batches discard observations older than the price watermark. The chart also breaks wherever observed prices are more than 60 seconds apart, or the score is missing. These rules prevent a later download from filling an outage.

Each down triangle marks a sampled transition below 50%. The first eligible sample can start a warning. A reading of 50% or higher ends the current warning. A later dip starts another row. Source order separates different quotes stamped in the same second. Consecutive low readings across a gap stay in the same row until a recovery is observed. Crossings inside the gap are unknown.

The episode review contract is `etf-warning-episodes-1`. All row times are market times in New York. Recovery duration is the difference between the first low sample and the first recovery, including a documented recovery at the closing bell. With a missing score, a break in sampling inside the interval, or a final gap of more than 60 seconds before a closing recovery, the duration cell is empty. Pending and unrecovered rows also have an empty duration. Two ordered samples at the same timestamp can produce a measured duration of zero seconds.

For starting price S, endpoint E, and lowest observed price L over the inclusive interval, the price change is (E − S) / S and the largest fall from entry is (S − L) / S. An unrecovered live row uses the last sampled price. An open episode with a verified closing score uses the official closing price when available. A missing endpoint price leaves its net change unavailable. The low includes only observed prices and can miss a lower price during a gap. Selecting a row highlights the observed portions of that episode in both panels. The daily decision appears once per ETF. An earlier intraday recovery remains recorded even if a later close schedules a sale.

The current day's batches travel with the fund's public summary. On a subsequent day's run the collector writes the session history under `intraday/<fund>/<session>.json` before replacing the batches in the summary with an archive reference. The chart reads back the selected date. Earlier summary-only records retain their original evidence. [SPY receipts](https://raw.githubusercontent.com/Chencharl/Trade_bo/forward-data/intraday-spy.json) · [VTI receipts](https://raw.githubusercontent.com/Chencharl/Trade_bo/forward-data/intraday-vti.json)

Through December 9, 2026, a first breach opened one owner-assigned GitHub issue per fund and session. Later crossings leave that issue in place. Once the official close is recorded, the session card and the original issue show whether the model scheduled a paper sale, recovered, or was already in cash. A missed official receipt leaves the outcome unknown. Only the existing official close and next-open collectors can change the paper account.

In a retrospective check using the December 4 regular-session final prices, the provisional calculation and official ledger both gave 68.10% for SPY and 67.89% for VTI at display precision. A separate local replay used the December 4 minute closes, simulated five-minute polls and omitted the 11:47 and 11:52 ET collections. Each fund retained 373 distinct prices across 76 polls. Of these, 348 were eligible for scoring, and the omitted interval stayed blank. Both checks predate forward intraday collection. Generated tests cover a brief breach and recovery, delayed data, duplicate delivery attempts, and a holiday and early close.

![Generated session example with a selected SPY warning, a gap in the VTI warning and each fund’s closing decision.](etf-intraday-history.png)

## Waiting for confirmation

The session monitor compares every recorded dip below 50% for SPY and VTI, from the start of forward sampling through the selected New York trading date. Each table shows immediate confirmation alongside 5, 10 and 15 minutes of continuously sampled low scores. Select a wait in either table to inspect both funds under the same rule. From December 10 the [frozen forward rules](STRATEGY_FORWARD_MINUTE_ALERTS.md) handle live notifications.

- **Quick recoveries filtered** counts dips that returned to 50% or higher within the chosen wait, before a confirmation, with continuous coverage. An ongoing dip or an unobserved interval cannot establish a quick recovery.
- **Sell days missed** counts official closing decisions that scheduled a sale when the rule had no confirmation that day. Each sale counts once, even on a day with several dips. The denominator is sale days with at least one eligible score. Sales without scores are listed separately. When there are no assessable sales the table shows a dash. Compare against the immediate row to isolate additional misses from waiting.
- **Mean price move** is the equally weighted signed change from the first observed low-score price to the first qualifying quote, averaged over confirmed episodes. A negative value means the price fell further. The detail lists both prices and the collection time and latest price at which that alert could have been seen. A batch can include a recovery before it reaches the monitor. These prices describe a warning, while the separate official strategy prices its paper trade at the next opening.

The calculation is `etf-warning-waits-1`. Each timer uses elapsed market timestamps. A break in collection, more than 60 seconds between quotes, or a missing score resets the clock at the next scored observation below 50%. A score of exactly 50% ends the episode. If a low run qualifies again after an outage before any observed recovery, that episode still counts only once per rule. The official close can establish a final recovery with continuous coverage to the bell. Only an eligible sample collected before the bell can trigger a confirmation. A missed close leaves the outcome unknown.

On December 7 both funds officially held and neither had archived intraday scores. At the December 8 **13:24 ET** snapshot each had two eligible scores. All four were above 50%, the two collections were separated by a coverage gap, and the close was pending. That check contained zero sampled warnings and zero official sales. It cannot establish a preferred delay. [Public receipts at the checked revision](https://github.com/Chencharl/Trade_bo/tree/029e207f3fb959d43f4ecad29c4de9be100b05e1)

To reproduce the comparison locally, fetch the public receipts and run the same calculator as the browser. Supply a commit in place of the branch name to repeat a particular snapshot.

```bash
git fetch origin forward-data
node --import tsx scripts/compare-warning-waits.mjs origin/forward-data 2026-12-08
```

![Example using generated scores and prices. The tables show how increasing the wait can filter recoveries and also miss a closing sale.](etf-warning-waits.png)

## Five-minute collection record

The [session monitor](https://chencharl.github.io/Trade_bo/#lab-open) lists each scheduled New York time beside the actual collection and underlying quote times for SPY and VTI. A regular day has 78 windows beginning at 09:32 ET, a 13:00 close has 42, and a holiday has none. Each window runs up to the next scheduled time or the exchange close. Several polls can belong to one window. The default view shows the latest five. Select **With live prices** to find isolated successful collections.

On December 7, 2026 the workflow was enabled on the default branch. No intraday workflow run was created during the 09:30–16:00 session. The two scheduled runs that evening were created at 22:44 and 23:05 ET. The collector correctly skipped live quotes outside trading hours. On December 8 by 13:24 ET, 47 windows had started. The forward-ledger completion at 13:14 and a manual dispatch at 13:23 produced the only two polls per ETF. They fell in the 13:12 and 13:22 windows. The verified opening arrived shortly before the first poll. Both polls began a new segment, so each retained only its latest price. The earlier backup watched opening and closing receipts. It had no intraday checks. GitHub records the runs it created and documents the possibility of delayed or dropped schedules under load. The platform's internal reason for each absent trigger is unknown. [Evening run](https://github.com/Chencharl/Trade_bo/actions/runs/47981155206) · [Later scheduled run](https://github.com/Chencharl/Trade_bo/actions/runs/47983881308) · [Forward-triggered run](https://github.com/Chencharl/Trade_bo/actions/runs/48127866630) · [Manual run](https://github.com/Chencharl/Trade_bo/actions/runs/48129597952) · [GitHub scheduling documentation](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)

The audit and new live-eligibility version is `etf-sampling-1`. New live batches record it in `eligibilityVersion`; older batches use the original twenty-minute ceiling. A live receipt uses the collection clock to assign its window. A fresh quote can precede its scheduled time by up to two minutes and can be at most five minutes old at collection. Price-only observations before the verified opening can establish collection coverage. A stale quote remains visible with its actual timestamp. The stricter freshness check applies prospectively to new live scores. Earlier scores retain their original receipts.

If the source fails or returns a stale quote, the live job tries again after 8 and 20 seconds, subject to the window deadline. An expired targeted retry cannot generate a live observation. Each invocation independently audits recent sessions, even after a failed live step. For completed missing windows it requests the historical one-minute bar ending at the exact scheduled time. It stores the bar's close, retrieval time and source digest separately under `sampling/<fund>/<date>.json` on `forward-data`. Repeated audits preserve the original recovery. A missing or invalid bar remains a gap. The collector retries recent gaps within seven calendar days, including after the bell. Only the original live tape feeds the score chart, waiting-time study and market-warning notifications.

The GitHub job assigns the owner one collection-incident issue per ETF and trading day. Later audits update its counts, including recovered prices. A hosted session clock starts from premarket or midday schedules, a completed forward-ledger run, or a manual dispatch. Once running, it reads exchange hours and checks receipts throughout the session, independently of subsequent five-minute cron events. Two bounded shifts cover a full day. If a fresh receipt is missing it dispatches the collector, then checks again after three minutes. A separate timer on the owner's signed-in Mac reads the published exchange calendar and checks receipt coverage. It can dispatch a targeted retry after one minute and check again after three. It also checks the last window after an early or regular close. The Mac must be awake, online and signed in to GitHub CLI. GitHub's own schedule works independently. Neither trigger guarantees delivery during a simultaneous outage. The dashboard and the Mac timer do not need a browser or chat left open. Refresh the standalone backup with `python3 scripts/install_spy_watchdog.py --intraday`.

![Local verification of the December 7 sampling log. The December 8 retrieval times shown are from the local check. The live site reports the retrieval times of its own published audit.](etf-sampling-coverage.png)

## Replaying recovered prices

Open a trading date in the session monitor. The blue dots are scores the collector actually recorded. The brown dots answer a different question: using the opening and frozen model for that date, what score would the saved historical minute close have produced? Both funds use the same time and score scales. Expand **Inspect sampled scores** for the price, exact market time and retrieval time of each dot.

| Session (ET) | Fund | Live scores | Recovered prices scored | Lowest replay score (ET) | Replay points below 50% | Official close |
| ------------ | ---- | ----------: | ----------------------: | ------------------------ | ----------------------: | -------------- |
| 2026-12-07   | SPY  |           0 |                      78 | 68.10% at 10:07          |                       0 | 68.91%, held   |
| 2026-12-07   | VTI  |           0 |                      78 | 68.10% at 14:57          |                       0 | 68.35%, held   |
| 2026-12-08   | SPY  |          32 |                      70 | 65.49% at 09:52          |                       0 | 66.50%, held   |
| 2026-12-08   | VTI  |          32 |                      70 | 65.71% at 09:52          |                       0 | 66.40%, held   |

Across 296 recovered prices there were zero sampled breaches and thus zero evidenced additional first alerts. Between sampled times, the score is unknown. Each fund's December 7 opening receipt arrived after the session. On December 8 the first 44 recovered points per fund also preceded its opening receipt. Those points could only be scored retrospectively. [December 7 monitor](https://chencharl.github.io/Trade_bo/?session=2026-12-07#lab-open) · [December 8 monitor](https://chencharl.github.io/Trade_bo/?session=2026-12-08#lab-open) · [Pinned source receipts](https://github.com/Chencharl/Trade_bo/tree/1b74fc18c119bdbcbe08ed1d764cbdfdead9b231)

![December 8 recovered-price replay with recorded scores, recovered samples and both official holds.](etf-recovery-replay.png)

The replay contract is `etf-recovery-replay-1`. For each missed five-minute collection window, score only the saved close of the one-minute bar ending at the scheduled time. Use the fund’s frozen weights and seed, its daily history up to the preceding close, and the verified opening and distribution for the selected session. Without that opening, the price is visible and its score stays empty. Live scores retain their original values and timestamps. Each replay file identifies its input audit by SHA-256.

The notification policy allows one first breach per fund per session. A recovered score strictly below 0.5 at or after the opening receipt supports one possible extra first alert if the live tape had none. If the live tape already shows a breach, an earlier eligible replay point can change its possible timing. Several low dots can belong to the same dip. Gaps provide no evidence for its duration or for a 5-, 10- or 15-minute confirmation. Only the official close receipt supplies the final trading decision. A replay never issues an alert or changes a paper order.

The intraday workflow publishes a separate dated file under `replay/<fund>/` after auditing the saved samples. It rechecks the most recent seven calendar days as receipts arrive. To reproduce the table offline after fetching this public revision, run these commands at the repository root:

```bash
git fetch origin forward-data
evidence=$(mktemp -d)
git archive 1b74fc18c119bdbcbe08ed1d764cbdfdead9b231 | tar -x -C "$evidence"
for fund in SPY VTI; do
  python scripts/etf_replay.py "$evidence" --symbol "$fund" --day 2026-12-07 --day 2026-12-08
done
```

## One-minute replay on December 7 and 8

The [expanded minute study](STRATEGY_MINUTE_WAITS.md) covers both ETFs from January 2022 and compares confirmation waits against historical and recorded closing decisions.

Did a brief model warning fall between the five-minute collections? On these two dates, all 1,560 regular-session minute closes were available. None produced a score below 50%. The closest approach for both funds was at 09:54 ET on December 8, two minutes after the lowest five-minute replay point. The new minute scores agreed with the earlier replay at all 296 overlapping prices to the stored precision.

| Trading date (ET) | Fund | Minute closes before / after opening receipt | Lowest minute score (ET) | Sampled low stretches | Possible after-receipt alerts (5 / 10 / 15 min) |
| ----------------- | ---- | -------------------------------------------- | ------------------------ | --------------------: | ----------------------------------------------- |
| Dec 7             | SPY  | 390 / 0                                      | 67.88% at 09:36          |                     0 | No eligible time                                |
| Dec 7             | VTI  | 390 / 0                                      | 68.01% at 09:36          |                     0 | No eligible time                                |
| Dec 8             | SPY  | 224 / 166                                    | 65.43% at 09:54          |                     0 | 0 / 0 / 0                                       |
| Dec 8             | VTI  | 224 / 166                                    | 65.67% at 09:54          |                     0 | 0 / 0 / 0                                       |

The blue-gray session monitor includes both dates. Gray dots use opening receipts that became available later. Blue dots fall at or after receipt arrival. The table compares the same waits separately on each side of that boundary. On December 8 the first eligible minute closed at 13:15 ET. The four official closes all held. The absence of low minute closes leaves these two sessions unable to distinguish which waiting rule works better. A dip and recovery inside one minute would also escape this test. [December 7](https://chencharl.github.io/Trade_bo/?session=2026-12-07#lab-open) · [December 8](https://chencharl.github.io/Trade_bo/?session=2026-12-08#lab-open)

![December 8 minute-score replay showing both funds, the opening receipt times and the three confirmation counts.](etf-minute-replay.png)

**Timing.** The research contract is `etf-minute-close-replay-1`. Each observation uses the regular-session close of a one-minute bar, labeled at its ending time from 09:31 through 16:00 ET. A low stretch starts at the first close strictly below 50% and recovers at the first close at or above 50%. Duration runs from the first observed low to the observed recovery. If either boundary is unobserved, duration stays blank. Gaps split the observed stretches. They may hide either a continued low or a recovery.

**Confirmations.** A 5-minute wait starting at a low 10:00 close can first qualify at 10:05 if all six closes are low. Each rule counts once per continuous stretch in each receipt period. A missing bar or a change in receipt availability resets the clock. The 16:00 bar helps measure the stretch, but the bell ends intraday alert eligibility. These are simulated counts. Live alerts, their timestamps and paper orders keep using their original records.

**Reproduction.** Yahoo Finance supplied the regular-session one-minute chart responses, retrieved December 9, 2026. The generator verifies the symbol, currency, exchange time zone and bar interval, then evaluates the fund's locked model with its preceding history and verified opening. The published file contains derived scores in integer millionths, rounded down to preserve the threshold, with a null at any missing minute. Each fund and date includes the SHA-256 of its normalized time/price pairs, frozen model and seed identifiers, and overlap counts. [Derived minute scores](../public/research/etf-minute-replay.json) · [Pinned opening and five-minute receipts](https://github.com/Chencharl/Trade_bo/tree/f9cfecc2014c38b8fb9c304cd0ee54da695185a4)

To rebuild, install the forward dependencies and fetch the evidence branch. Supply a private directory for the four original chart files. The command uses the existing files offline, downloading any missing file while the provider still serves that history. To rerun the duration and confirmation checks from the published scores, run `npm test`.

```bash
git fetch origin forward-data
python scripts/etf_minute_replay.py /path/to/private/chart-archive > /tmp/etf-minute-replay.json
cmp /tmp/etf-minute-replay.json public/research/etf-minute-replay.json
```
