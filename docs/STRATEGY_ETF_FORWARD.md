# SPY and VTI forward comparison

[Open the comparison](https://chencharl.github.io/Trade_bo/#lab-etfs) · [SPY receipts](https://raw.githubusercontent.com/Chencharl/Trade_bo/forward-data/ledger.json) · [VTI receipts](https://raw.githubusercontent.com/Chencharl/Trade_bo/forward-data/vti.json)

Does the frozen SPY strategy still help when applied to the broader US market? Starting December 3, 2026, VTI runs the same neural model, scaler, 0.50 threshold and monthly trend filter on its own prices and distributions. Each active account competes with holding its own ETF. No VTI observations were used to fit the model or select parameters for this test. The first annual VTI review covers observations through December 3, 2027.

## When a signal counts

The VTI protocol, `vti-forward-1`, was registered on December 2 ET. The first signal is due after the December 3 regular close. Its earliest eligible fill is the December 4 regular open. Three VTI accounts start with $10,000 cash each. A buy is priced 0.02% above the observed open and a sale 0.02% below. Commission is 0.01% of the simulated fill value. The simulation permits fractional shares and pays zero cash interest. Dividends accrue to the prior holder on the ex-date and become spendable at the first regular open after the payment date.

The [launch record](../public/research/vti-forward-start.json) pins the SPY model, simulator and a separate VTI feature history. We checked 1,739 VTI sessions from January 2, 2020 through December 2, 2026. The frozen seed stores older month-end total-return levels for the trend state and 127 recent daily levels for the model. The December 2 anchor close is $364.51. Historical levels initialize features only. The first VTI probability is computed from the first prospective close.

The collector uses Yahoo regular-session bars and checks VTI ex-dates against Vanguard's distribution history. Vanguard supplies the distributions and payment dates. Conflicting ex-dates, splits or unavailable prices stop publication. Each ledger records the exchange time, actual collection time and source response hashes. The cost rules, the midnight New York deadline, retries and the append-only check follow the [existing SPY protocol](STRATEGY_SPY_FORWARD.md). A missed signal carries the account's previous position. Both ledgers update through [scheduled Actions](https://github.com/Chencharl/Trade_bo/actions/workflows/spy-forward.yml), independently of an open browser. [Vanguard VTI distributions](https://advisors.vanguard.com/investments/products/api/funds/0970/pricing/distributions)

## How to read the comparison

For `etf-pair-1`, all six comparison accounts start in cash immediately before the December 4 open. The SPY column uses the original timestamped SPY signals to run three accounts from that shared starting point. Earlier SPY gains and costs remain in the [original SPY ledger](https://chencharl.github.io/Trade_bo/#lab-forward). The page reports through the latest **completed close available for both funds**. A late ledger holds the comparison at the preceding common close. Before the first common close, the page shows the pending start and the latest receipts for each fund.

Net return is closing account value divided by $10,000, minus one. Closing value includes cash, ETF shares and unpaid dividend entitlements after trading costs. Maximum drawdown is the greatest percentage drop in closing value from the previous high, including the initial $10,000 in the high-water mark. Intraday highs and lows are outside this measure. The small figure below each strategy is its metric minus the corresponding buy-and-hold metric. The rightmost column subtracts SPY from VTI in percentage points for both figures. A positive net-return difference favors VTI. A negative drawdown difference means VTI experienced the shallower loss. Both funds own many of the same companies, so this is one test on a broader US portfolio.

![The two forward tests with separate buy-and-hold controls and a shared December 4 starting date.](etf-forward.png)

## Validation

The side-by-side accounting was checked against the frozen Python simulator at five endpoints in a generated 183-session rehearsal. All 60 net-return and maximum-drawdown comparisons (two funds, three accounts, two metrics and five endpoints) agreed within 1e-10 in fractional units. The rehearsal includes skipped signals, dividends, reinvestment and trading costs. A separate hand-calculated fixture checks each ETF against its own buy-and-hold account. Neither rehearsal enters the published ledgers.

## Reproduce

With the [forward requirements](../scripts/requirements-forward.txt) installed, the following commands verify each published ledger against its own seed and the same frozen model. The original seed is checked by SHA-256; downloading source history again may include revisions.

```sh
curl -fsSL https://raw.githubusercontent.com/Chencharl/Trade_bo/forward-data/vti.json -o vti.json
python scripts/spy_forward.py vti.json --symbol VTI --verify-only
curl -fsSL https://raw.githubusercontent.com/Chencharl/Trade_bo/forward-data/ledger.json -o spy.json
python scripts/spy_forward.py spy.json --verify-only
python -m unittest discover -s tests -p 'test_spy_forward*.py'
node --import tsx --test tests/etf-comparison.test.ts
```

## December 3–4 opening-day review

[Open the dated review](https://chencharl.github.io/Trade_bo/#lab-etf-launch) · [Archived JSON](https://raw.githubusercontent.com/Chencharl/Trade_bo/forward-data/recap-2026-12-04.json)

The review follows the December 3, 2026 close signal, the December 4 open and that day's close, all in New York time. GitHub Actions reads both published ledgers after the collectors finish. Each fund can advance independently. Where a receipt is pending, the corresponding result stays blank. A documented missed signal leaves the fresh active account in cash. An on-time signal can authorize an opening fill even if the opening print arrives late. Subsequent sessions cannot revise this dated review. The browser checks every five minutes and when reopened. After both closes arrive, this dated file is final. Later collector runs continue updating the daily and weekly archive.

The opening table reconstructs the six shared-start accounts from $10,000 each using the frozen simulator and each fund's observed open. It shows fractional shares, fill price, commission and adverse slippage. A disclosure below the table shows the original ledger fills on that date. The older SPY account may carry shares through an opening where its fresh comparison account buys. The closing table shows net dollar P&L and the dollar lead or shortfall against holding the same ETF. All six accounts enter from cash, so overnight price changes and distributions going ex at the first open do not enter the first-day return.

### Dollar attribution

For each fund, let `m` be its December 4 closing price minus its opening price, `h` the shares bought by its matched buy-and-hold account, and `q` the shares bought by the strategy. The three contributions under `etf-launch-recap-1` are:

| Contribution        | Dollars per account                                                          |
| ------------------- | ---------------------------------------------------------------------------- |
| ETF price move      | `h × m`, the intraday price gain or loss on the baseline's shares            |
| Position vs holding | `(q − h) × m`, the effect of holding a different quantity                    |
| Trading costs       | Negative commission minus the adverse fill-price impact on the shares traded |

Their sum equals the strategy's closing wealth minus $10,000. The bridge subtracts SPY's contribution from VTI's for each row. Its first three rows add to the difference in net P&L for the same strategy. Subtracting the buy-and-hold P&L difference gives the difference in the strategies' own-fund excess P&L. The scenario is descriptive; one session cannot establish a timing advantage.

![Opening-day recap in a test with generated prices and opposite positions.](etf-launch-example.png)

To reproduce, check out the data branch in a separate directory and run `python3 scripts/etf_launch_recap.py /path/to/forward-data` from the code checkout. The command reads the two recorded ledgers and prints the JSON report. The output contains only the dated phases, so later signals and account marks leave it unchanged.

## Daily and weekly reviews

[Open a trading day](https://chencharl.github.io/Trade_bo/#lab-etf-reviews) or [reopen December 4](https://chencharl.github.io/Trade_bo/?date=2026-12-04#lab-etf-reviews). Six simulated accounts start with $10,000 each at the common December 4 open. Shares, cash and unpaid dividends carry into each subsequent session. Pick a week and date to see the prior trading day's actual signal time, the opening order and the closing dollar gain or loss against holding that fund. The original ledger fills are available below the matched-account table.

### Latest paper-trading update

The first panel in Strategy Lab reads the two public receipt ledgers directly. It shows the last simulated opening trade, the day's dollar P&L after costs, and the dollar difference against holding the same ETF. The most recent close supplies the target and the trading calendar supplies its effective open. An unchanged target reads “Stay invested” or “Stay in cash.” After an opening receipt, closing P&L stays pending until a closing receipt arrives. Each fund shows its recording time and flags an overdue receipt.

On December 4, 2026, both rules held their own ETF throughout the session after entering at the open. Each SPY account lost $85.11 and each VTI account lost $81.00. Each finished level with its own buy-and-hold control. The Friday close kept both targets invested for Monday. [Dated receipts](https://github.com/Chencharl/Trade_bo/tree/c9bb38f171b1465f5454ab6f8c786e064d3e399e)

![December 4 simulated opening fills, after-cost results, and the December 7 plan as recorded at the Friday close.](etf-latest-session.png)

### From one close to the next

The ETF ledgers supply the exchange calendar and timestamps in New York time, including holidays and early closes. The archive accepts the preceding close's recorded target for its designated next open. A missed signal is marked in the daily review and the previous target carries forward. Dates can appear with just a signal or an opening receipt. A closing result requires that fund's closing receipt.

For each account, let `q0` and `q1` be shares before and after the opening trade. Using the previous close `P`, today's open `O`, close `C` and ex-dividend amount per share `D`, its gross dollar gain is `q0 × (O − P + D) + q1 × (C − O)`. The first position starts at zero shares. The frozen simulator credits dividends to the prior holder on the ex-date and can reinvest at the first available open after the payable date. Each order uses 1 bp commission on fill value and 2 bp adverse slippage on opening value. A trade-free session has zero trading cost.

| Dollar contribution | Daily calculation                                                                          |
| ------------------- | ------------------------------------------------------------------------------------------ |
| ETF move            | Gross gain on the matched buy-and-hold shares, including dividends                         |
| Position            | Strategy gross gain minus buy-and-hold gross gain                                          |
| Costs               | Negative commission and slippage paid that day                                             |
| Net                 | Change in the account's closing wealth, checked against the sum of the three contributions |
| Against own ETF     | Strategy net gain minus the same fund’s buy-and-hold net gain                              |

### Reading a week

The weekly total adds unrounded daily dollars for dates with **both** closing receipts in the selected Monday–Friday week. Each row opens that day's receipts. Sort by absolute contribution to see which dates moved the total most in either direction. The VTI minus SPY view subtracts SPY from VTI for the selected strategy. In either own-fund view, subtracting the holding account cancels the common ETF contribution, leaving the effects of position and costs. Dollar totals add across days because each account carries its balance. Displayed cents may differ from an unrounded sum by a cent.

![Weekly comparison with generated prices and signals for three trading days.](etf-week-example.png)

### Equity, drawdown and cash intervals

[Open the paired charts](https://chencharl.github.io/Trade_bo/#lab-etf-reviews) · [Published path JSON](https://raw.githubusercontent.com/Chencharl/Trade_bo/forward-data/reviews/path.json)

Both charts share the same date and value scales. Each curve starts at $10,000 and adds the daily review’s after-cost dollar P&L at each recorded close. Drawdown is closing value divided by the highest value through that close, including starting capital, minus one. The last dated close is shown for each fund. A recorded opening trade appears on its strategy’s row as soon as its receipt arrives. Switching to the last 20 sessions keeps the full-history high-water mark.

Select a sale or its buyback to inspect the same cash interval. The interval starts just before trading at the sale open, after the overnight move and any ex-date entitlement. It ends just after trading at the repurchase open. An ongoing interval ends at the latest recorded open or close. A strategy that begins in cash has a separately labeled initial interval.

The detail compares the strategy with its own continuous buy-and-hold account over those exact times. On each observed open-to-close or close-to-next-open leg while the strategy is in cash, multiply the holding account’s shares by the ETF move. Include the ex-dividend amount in the overnight leg. Negative legs accumulate as declines avoided and positive legs as gains missed. These dollar amounts describe the moves between recorded prints. The net advantage equals declines avoided minus gains missed, minus the strategy’s commission and slippage, plus costs paid by the holder during the interval (such as dividend reinvestment). Each interval reconciles to the change in the two accounts’ dollar gap from its start to its endpoint. Prior gains or losses are excluded.

![Paired SPY and VTI chart with one selected sale and buyback. Prices and signals in this example are generated.](etf-path-example.png)

### Reproduction and updates

After the scheduled collector checks both ETFs, GitHub Actions builds the week files from the published ledgers and publishes the date index last. Each index entry names the exact Git blob for one week. An open browser refreshes the index every five minutes and when brought back into view. Collection runs on GitHub even when the browser is closed.

To reproduce a particular publication, check out its `forward-data` commit in a separate directory and run the following from the code checkout. The output includes the weekly files, the cumulative chart file and their index. The chart format is `etf-path-1`. The index pins its exact Git blob in `pathBlob`. The daily, weekly and index formats are versioned separately as `etf-session-1`, `etf-week-1` and `etf-review-index-1`. Published phases are checked before each update.

```sh
python3 scripts/etf_session_reviews.py /path/to/forward-data --output /tmp/tradebo-reviews
diff -r /path/to/forward-data/reviews /tmp/tradebo-reviews
```

### Why the next position is held

Each card joins the closing receipt to a versioned signal explanation by ETF, session, recorded timestamp, next opening, score and targets. The score minus the frozen 50% holding cutoff is measured in percentage points. It measures model output. It cannot be converted to a single ETF price move. An opening receipt keeps the preceding signal available for inspection. A missed close carries the existing position and has no new score.

The monthly filter uses dividend-adjusted total-return levels. A negative three-month return at month-end sets the target to invested. When this reading returns to zero or above, the strategy stays invested only if the level is above its ten-month mean. In subsequent nonnegative months the previous target carries forward.

For a currently negative reading, let L be the month-end level two months before the latest completed month and U the mean of the nine most recent completed monthly levels. At the next review a new month-end level X can produce a sale only when L ≤ X ≤ U. The first inequality ends the negative three-month reading. The second places X at or below its new ten-month mean. When L exceeds U, no closing level can trigger that sale. A cash position buys back when X < L. The displayed percentage bounds use the signal close as their common starting level. The next daily and month-end reviews use actual XNYS session closes.

GitHub Actions checks the published ledgers after collection. Starting after the December 4 closing baseline, a model or trend target change opens one issue per ETF and close, assigned to the repository owner. The next exchange opening receipt triggers a second issue with the matched account’s side, shares, price, commission and slippage. It reconciles share balances and costs before reporting the fill. A mismatch is flagged in that issue. The updater recognizes previously delivered issues even after closure. A missed signal, unchanged target or dividend reinvestment produces no change notice. The existing collection alerts still cover missing receipts. Delivery to email or mobile follows the owner’s GitHub notification settings.

Dates and times follow America/New_York. The collector waits for its 20-minute market-data delay and can publish later if the source or scheduled runner is late. Weekends and exchange holidays have no simulated session. Early closes move collection forward to the shortened session. [NYSE trading hours and holidays](https://www.nyse.com/trade/hours-calendars)
