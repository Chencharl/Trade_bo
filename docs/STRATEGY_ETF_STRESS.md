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

The collector is scheduled for 09:32 ET and every five minutes thereafter through 15:57 ET on regular trading days. XNYS supplies the actual opening and closing bells, including holidays and half days. GitHub Actions or the feed can run late. A quote over ten minutes old is flagged on screen. Only a batch with a latest price no more than twenty minutes old can create a new warning. Before the verified opening receipt arrives, a price can appear with the score pending.

The intraday observation contract is `etf-intraday-2`. Each fund uses its own verified opening, ex-date distribution, prior daily history and frozen weights. Substitute the sampled price for today's close and evaluate the same eight features. Starting at that price, test each lower whole cent through a 20% decline and report the first score strictly below 0.5. Exactly 0.5 stays invested. If the current score qualifies, the additional drop is zero. If the scan finds no qualifying price, show its lower bound. The price threshold is conditional on that session’s opening and history.

Each successful poll saves its collection time, the latest provider quote time and price, a source digest, the available opening receipt time, and all new observations examined in that poll. These observations come from completed regular-session minute closes and the latest timestamped trade. Two different prices can occur at a minute boundary. Both retain their source order. A poll that repeats an old quote remains in the record with no new plotted point. An unavailable quote creates no price. Scores are eligible only with a verified opening already available and a sufficiently fresh feed. A later poll leaves previously unscored prices unscored.

The chart spans the exchange opening and closing bells. Each price panel has its own dollar scale. The score scale is 0–100% for both funds. A missing five-minute collection bucket, a poll or quote gap longer than 7½ minutes, or a late first poll starts a new segment at its newest quote. Later batches discard observations older than the price watermark. The chart also breaks wherever observed prices are more than 60 seconds apart, or the score is missing. These rules prevent a later download from filling an outage.

Each down triangle marks a sampled transition below 50%. The first eligible sample can start a warning. A reading of 50% or higher ends the current warning. A later dip starts another row. Source order separates different quotes stamped in the same second. Consecutive low readings across a gap stay in the same row until a recovery is observed. Crossings inside the gap are unknown.

The episode review contract is `etf-warning-episodes-1`. All row times are market times in New York. Recovery duration is the difference between the first low sample and the first recovery, including a documented recovery at the closing bell. With a missing score, a break in sampling inside the interval, or a final gap of more than 60 seconds before a closing recovery, the duration cell is empty. Pending and unrecovered rows also have an empty duration. Two ordered samples at the same timestamp can produce a measured duration of zero seconds.

For starting price S, endpoint E, and lowest observed price L over the inclusive interval, the price change is (E − S) / S and the largest fall from entry is (S − L) / S. An unrecovered live row uses the last sampled price. An open episode with a verified closing score uses the official closing price when available. A missing endpoint price leaves its net change unavailable. The low includes only observed prices and can miss a lower price during a gap. Selecting a row highlights the observed portions of that episode in both panels. The daily decision appears once per ETF. An earlier intraday recovery remains recorded even if a later close schedules a sale.

The current day's batches travel with the fund's public summary. On a subsequent day's run the collector writes the session history under `intraday/<fund>/<session>.json` before replacing the batches in the summary with an archive reference. The chart reads back the selected date. Earlier summary-only records retain their original evidence. [SPY receipts](https://raw.githubusercontent.com/Chencharl/Trade_bo/forward-data/intraday-spy.json) · [VTI receipts](https://raw.githubusercontent.com/Chencharl/Trade_bo/forward-data/intraday-vti.json)

A first breach opens one owner-assigned GitHub issue per fund and session. Later crossings leave that issue in place. Once the official close is recorded, the session card and the original issue show whether the model scheduled a paper sale, recovered, or was already in cash. A missed official receipt leaves the outcome unknown. Only the existing official close and next-open collectors can change the paper account.

In a retrospective check using the December 4 regular-session final prices, the provisional calculation and official ledger both gave 68.10% for SPY and 67.89% for VTI at display precision. A separate local replay used the December 4 minute closes, simulated five-minute polls and omitted the 11:47 and 11:52 ET collections. Each fund retained 373 distinct prices across 76 polls. Of these, 348 were eligible for scoring, and the omitted interval stayed blank. Both checks predate forward intraday collection. Generated tests cover a brief breach and recovery, delayed data, duplicate delivery attempts, and a holiday and early close.

![Generated session example with a selected SPY warning, a gap in the VTI warning and each fund’s closing decision.](etf-intraday-history.png)
