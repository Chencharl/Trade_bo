# Would a different quote change the decision?

[Open the session monitor](https://chencharl.github.io/Trade_bo/#lab-open) · [December 15 replay](https://chencharl.github.io/Trade_bo/?session=2026-12-15#lab-open) · [Review archive](https://github.com/Chencharl/Trade_bo/blob/forward-data/signal-bands.json)

A score of 50.01% puts the model on the invested side. If a small price difference also produces a score below 50%, the reading is sensitive. TradeBo flags that uncertainty and keeps the original signal.

![December 15 retrospective score ranges and official results for SPY and VTI](etf-score-bands.png)

## What the range measures

The question is how much the score moves when only the latest price changes. The empirical range has no guaranteed coverage. It cannot estimate the chance of a crash, forecast accuracy or the uncertainty in the model weights. Intraday prices are dependent and several providers can share underlying market data.

The separate calculation contract is `etf-score-band-1`. It preserves the frozen [minute rules](../research/etf-minute-forward.json), opening data, weights, cost assumptions and paper ledger.

1. Use [five fixed sessions](../research/etf-session-health.json) and calculate each ETF separately. Match eligible first Yahoo minute closes to their later Yahoo readings. For a second comparison use those same minutes where Tencent also reported a valid price. Exclude price-only minutes, backfills and unmatched observations. Keep the two sample counts separate.
2. Within each day and comparison, sort absolute dollar differences from the first reading. Take the value at one-based rank `ceil(0.95 × n)`. Use the largest available daily value across the two comparisons and all prior test days reviewed before today's open. Freeze it for the session. A missing source contributes no estimate. The initial day can only demonstrate the calculation after the fact. Once the five days are over, the calibration window stays fixed.
3. For each new eligible price, keep the official opening gap, distributions and preceding history fixed. Recompute the frozen score at the first price, both exact price limits and every interior $0.001 offset in either direction. Verify the original score. Take the smallest and largest scores on this grid. A nonmonotone model can have an interior extreme. The grid may miss narrower changes. A radius above $2 fails validation.
4. The target is cash below 50% and invested at or above 50%. A sensitive interval satisfies `low < 0.5 <= high` using unrounded scores. An invested target can mean holding or buying, depending on the existing position. The formal action comes from the independent closing receipt.

## Alerts and verification

The [local viewer](../scripts/open-comparison.command) reads the newest score from the Mac's SQLite journal. It polls every 15 seconds during the selected session. The public page reads published batches, normally every five minutes. The view labels a local score older than two minutes or a public score older than seven minutes as stale during trading. No local journal or private comparison file is uploaded.

A sensitive minute requests an early checkpoint. The hosted writer creates one owner-assigned GitHub issue per continuous stretch, keyed by ETF and first minute. An unobserved minute or a stable reading ends the stretch. A retry checks for the original issue, including closed issues. The displayed receipt confirms issue creation. GitHub scheduling, checkpoint handover and personal notification settings can affect delivery.

The ordinary warning clock still requires six consecutive actual scores below 50% over five elapsed minutes after the verified opening receipt. The opening gate, missing-minute reset and pre-bell cutoff still apply. A sensitive interval alone cannot start that clock or change a trade.

The [audit](../.github/workflows/etf-minute-audit.yml) runs after the bell with at least a 30-minute wait. It compares all confirmation times on exactly matched minutes for the original, lower and upper score paths. The edges are stress scenarios that can use a different price offset each minute. It separately compares later Yahoo readings and, on the three-way overlap, Tencent. A later score outside the range counts as a miss even if it leaves the decision unchanged. Missing windows remain unknown. The page shows the actual closing action and repeats the price test around the official closing level. When the first bell minute is available it also checks the target from each available bell price against that action. A missing bell price stays missing. A live crossing or a sensitive official close prompts an end-of-day GitHub review. Replays never send retroactive live alerts.

## First observation

[December 15 inputs](https://github.com/Chencharl/Trade_bo/tree/4aee248089af8da6a662930282bbee916bfa2d7c) yielded 369 scored minutes per ETF with both later prices. The retrospective ranges used those same observations. This is an in-sample check. Neither ETF produced a five-minute confirmation on any compared path. Both official positions remained invested.

| ETF | Price radius | Official score | Range at official close | Later Yahoo scores outside | Tencent scores outside |
| --- | -----------: | -------------: | ----------------------: | -------------------------: | ---------------------: |
| SPY |      ±3.003¢ |        63.439% |          63.424–63.454% |                     18/369 |                 17/369 |
| VTI |      ±3.772¢ |        63.501% |          63.463–63.538% |                     18/369 |                 18/369 |

SPY's three bell readings agreed on the target. VTI lacked the first 16:00 ET minute receipt. Its independent daily close is available. The last scored minute for both funds was 15:59 ET.

## Check around 50%

The [historical sensitivity study](STRATEGY_PRICE_STRESS.md) selected dates close to the boundary. The range check covers the 98 full sessions with no missing prices for either ETF, using the December 15 radii above. Each fund had 36,162 minute observations from 09:51 through 15:59 ET. Every minute where a tested historical grid offset within the radius changed the target also had a range straddling 50%.

| ETF | Continuous stretches across 50% | Days with a different five-minute confirmation list on either edge | Sensitive daily close                                                                        | Closing score range |
| --- | ------------------------------: | -----------------------------------------------------------------: | -------------------------------------------------------------------------------------------- | ------------------- |
| SPY |                             275 |                                                              45/98 | [Oct 22, 2026](https://chencharl.github.io/Trade_bo/?priceDay=2026-10-22&shock=20#lab-price) | 49.991–50.041%      |
| VTI |                             401 |                                                              51/98 | [Mar 2, 2023](https://chencharl.github.io/Trade_bo/?priceDay=2023-03-02&shock=-32#lab-price) | 49.612–50.032%      |

Only one closing decision per fund was sensitive. A day can have several short stretches. These deliberately selected days and pointwise stress paths cannot estimate future alert frequencies. They differ from replaying the observed signed price differences minute by minute.

## Reproduce

Use the project's Python 3.12 environment. Run the following against a disposable copy of the data branch. Remove the generated summary from the copy before rebuilding. A historical three-way comparison needs the same-day private Tencent archive. The live endpoint serves only the current session. Without the archive a historical rebuild can verify the Yahoo path alone.

```sh
python -m unittest discover -s tests -p test_etf_bands.py -v
python scripts/etf_band_review.py /path/to/copy --reference /path/to/TradeBo-Tencent-2026-12-15.json
```

For the 98-day boundary check, use the [historical cache](STRATEGY_MINUTE_WAITS.md#reproduce) and run `python scripts/verify_etf_bands.py /path/to/expansion`. This reads the published December 15 gap statistics and checks the minute and daily score ranges against the earlier study's signed offsets.

The [review script](../scripts/etf_band_review.py) refuses publication with private inputs. The hosted job independently reads the keyless feed and publishes derived comparisons only. [Collector calculations](../scripts/etf_bands.py) · [Original protocol and delivery](STRATEGY_FORWARD_MINUTE_ALERTS.md)
