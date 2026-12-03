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
