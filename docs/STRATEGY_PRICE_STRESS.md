# How many cents change a warning?

[Open the paired replay](https://chencharl.github.io/Trade_bo/#lab-price) · [Download the derived results](../public/research/price-stress.json) · [Five-session data check](STRATEGY_FORWARD_MINUTE_ALERTS.md)

On January 25, 2022, VTI first confirmed at 14:25 ET in the historical replay. Applying the December 15 Yahoo revisions minute by minute broke the run at 14:20. The next six low scores ended at **14:46**, a 21-minute delay. The SPY confirmation stayed at 13:37. [Inspect both timelines](https://chencharl.github.io/Trade_bo/?priceDay=2022-01-25&shock=y#lab-price)

![Historical SPY and VTI alerts before and after a price perturbation](etf-price-stress.png)

## One day of measured differences

On December 15, 2026, both funds had 369 scored minutes from 09:51 through 15:59 ET. Three prices were available at each of those times. The reference is the first timely Yahoo price. Each alternative contributes its own signed difference in dollars at that minute. Each fund keeps its own series. Differences can reflect timing, rounding or revisions. They do not establish the true market price.

| Comparison with the first Yahoo reading | P95 absolute gap | Largest gap | Flipped minutes | Days with any confirmation change | First earlier / later / gone / new |
| --------------------------------------- | ---------------: | ----------: | --------------: | --------------------------------: | ---------------------------------: |
| SPY · Yahoo after close                 |            3.00¢ |      14.06¢ |              31 |                                10 |                      1 / 1 / 0 / 0 |
| SPY · Tencent                           |            3.00¢ |      14.56¢ |              33 |                                10 |                      1 / 1 / 0 / 0 |
| VTI · Yahoo after close                 |            3.77¢ |      10.50¢ |              42 |                                 9 |                      1 / 2 / 0 / 0 |
| VTI · Tencent                           |            3.77¢ |      10.00¢ |              47 |                                11 |                      1 / 2 / 0 / 0 |

Gap sizes describe the calibration day. Changes describe 98 complete historical dates and 36,162 observed minutes per fund. The first confirmation can stay put while a later confirmation changes. The two paths had the same first-alert outcomes. The close is outside both paths. The VTI collection gap at 16:00 stays missing.

## How small a persistent difference mattered?

The fixed test adds the same signed amount to each observed minute price. A separate test applies that amount to the historical daily close. The table gives the smallest tested magnitude across eligible dates for each outcome. A positive sign raises the input price. The frozen neural network can respond in either direction.

| Fund |                                                                   Closing exit changes | First earlier | First later |                                                              Entire warning disappears | A new warning appears |
| ---- | -------------------------------------------------------------------------------------: | ------------: | ----------: | -------------------------------------------------------------------------------------: | --------------------: |
| SPY  |  [+2.0¢](https://chencharl.github.io/Trade_bo/?priceDay=2026-10-22&shock=20#lab-price) |         +0.9¢ |       −0.6¢ | [−5.2¢](https://chencharl.github.io/Trade_bo/?priceDay=2026-03-06&shock=-52#lab-price) |                 +8.6¢ |
| VTI  | [−3.2¢](https://chencharl.github.io/Trade_bo/?priceDay=2023-03-02&shock=-32#lab-price) |         +0.1¢ |       −0.1¢ |  [−0.2¢](https://chencharl.github.io/Trade_bo/?priceDay=2023-01-20&shock=-2#lab-price) |                +11.8¢ |

- SPY on October 22, 2026 scored 50.01599%. Adding 1.9¢ left it at 50.00012%. Adding 2.0¢ took it to 49.99929%, changing hold to exit.
- VTI on March 2, 2023 scored 49.82202%. Subtracting 3.1¢ left it at 49.99470%. Subtracting 3.2¢ raised it to 50.00028%, changing exit to hold.
- VTI on January 20, 2023 lost its 15:58 confirmation under a persistent −0.2¢ offset. The closing exit survived. A warning and an order answer different questions.

These are selected sensitivity examples. A single calibration day cannot estimate the chance of a missed exit. P95 and maximum tests maintain an extreme gap throughout a session. Sub-cent steps measure numerical sensitivity. Prices are historical observations and model inputs, with no claim that trades could execute at those increments.

## Study design

This priority-one data quality study uses contract `etf-price-stress-1`. It reads the frozen model and the [existing minute archive](STRATEGY_MINUTE_WAITS.md). It does not update the five-session study, forward ledger, warning queue, model or cost assumptions.

- **Screen.** Use all 1,221 paired historical dates with minute data from January 3, 2022 through November 27, 2026, before either forward ledger began. The ten wholly uncovered dates in the archive are excluded. Select a date if either baseline minute score in the test window or either daily score is within 0.5 percentage points of 50%, inclusive. SPY qualified on 95 dates, VTI on 96, both on 80, either on 111. Selection uses information from the whole day. It is retrospective.
- **Window.** Start a new clock at 09:51 ET to match the first common calibration score. This is a historical alignment convention. A live timer still waits for its own verified opening receipt. Stop strictly before the exchange close, including early closes. A missing minute resets the clock. Thirteen dates with incomplete observations remain inspectable and are excluded from both funds' intraday totals. Timing summaries use 98 common complete dates.
- **Inference.** For each observation, compute the [frozen features](STRATEGY_SPY_DAILY.md) again using the preceding 126 daily observations, that day's unchanged open, ex-date distribution and perturbed price. The perturbed value affects only that observation. Keep prior positions and daily history fixed. A flip means the original and recomputed scores fall on opposite sides of the strict score < 0.5 rule. Equality stays invested. The sixth consecutive low minute closes the five-minute wait. Each continuous run confirms once. Compare the first time on each path and separately compare the full lists of times. Disappearance requires at least one baseline confirmation and none after stress.
- **Closing decision.** Use the daily close independently of the final minute. Count a changed exit only when the prior daily target was invested. Each ETF had 101 such dates in the 111-day sample. The other dates can show a buy or continued cash. They cannot generate a new sale.
- **Offsets.** Measured paths add the later reading minus the first reading at the identical Eastern minute. P95 uses the nearest rank of absolute differences, including zeros. Fixed tests use both signs of each provider's P95 and maximum, then every tenth of a cent from −20¢ to +20¢. The minimum is a grid result. No interpolation or monotonicity assumption is used.

## Verification and reproduction

The [generator](../scripts/etf_price_stress.py) checks the source archives against the original digests, reproduces the baseline minute and daily scores, and compares both first-reading columns to the [pinned receipts](https://github.com/Chencharl/Trade_bo/tree/4aee248089af8da6a662930282bbee916bfa2d7c). Only derived model results and aggregate gap statistics are published. The private Tencent file stays local. Exact source regeneration requires the [historical cache](STRATEGY_MINUTE_WAITS.md#reproduce) and that day's local comparison.

With the Python 3.12 research environment and PyArrow installed, run the following from the repository root.

```sh
git fetch origin forward-data
python scripts/etf_price_stress.py /path/to/chart-cache /path/to/TradeBo-Tencent-2026-12-15.json --output /tmp/price-stress.json
cmp /tmp/price-stress.json public/research/price-stress.json
```

The [Python tests](../tests/test_etf_price_stress.py) and [full-grid browser arithmetic checks](../tests/price-stress.test.ts) run without private records. The latter independently count six consecutive closes at every offset. The publication check also recomputed changed minute boundaries and neighboring offsets with scalar inference. Two local builds matched byte for byte.

Minute numbers count elapsed minutes since 09:30. The bell index is reserved for the daily test. In the JSON, `lows` holds inclusive baseline intervals, `missing` holds gaps, and `flips` lists changed indices by scenario. Each `grid` triple holds a minute and an inclusive range of signed tenths of a cent where its decision changes. Multiple ranges are allowed. `closeGrid` scores are stored as the floor of the score multiplied by 100,000,000. Decisions use full precision. `shock=y` and `shock=t` select the measured paths. Integer links use signed tenths of a cent.
