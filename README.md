# TradeBo

**TradeBo helps individual investors understand market risk, evaluate trading strategies, and measure whether reducing exposure is worth the cost.**

When a strategy sells to avoid a loss, does it buy back in time for the recovery? Strategy Lab tracks each decision from the close to the next simulated trade, including fees, slippage and missed gains.

**[Track SPY and VTI during the trading day](https://chencharl.github.io/Trade_bo/#lab-open)** · **[Latest paper-trading update](https://chencharl.github.io/Trade_bo/#lab-etf-reviews)** · [Stress-test the next open](https://chencharl.github.io/Trade_bo/#lab-stress) · [Compare the two funds](https://chencharl.github.io/Trade_bo/#lab-etfs) · [SPY opening receipts](https://chencharl.github.io/Trade_bo/#lab-forward) · [Explore the historical test](https://chencharl.github.io/Trade_bo/#lab-spy-daily)

**Phase 1 · Can we trust the data?** [Follow the five-session check](https://chencharl.github.io/Trade_bo/#lab-open) for SPY and VTI. See which minutes arrived on time and whether small price differences could push either score across 50%. After the close, compare five-minute warnings and the official decision. [How the score range works](docs/STRATEGY_SCORE_BANDS.md) · [Check a third price without a key](docs/STRATEGY_FORWARD_MINUTE_ALERTS.md#keyless-minute-check)

[How many cents change a warning?](https://chencharl.github.io/Trade_bo/#lab-price) Replaying one day of Yahoo price revisions changed the first five-minute alert on 2 of 98 historical days for SPY and 3 for VTI. [See which dates changed and why](docs/STRATEGY_PRICE_STRESS.md).

In the stress test, choose a past sell-off or enter your own opening gap and intraday move. The two charts show when each model would sell and what that delay would cost on your position. [December 4 starting positions and results](docs/STRATEGY_ETF_STRESS.md)

Three simulated accounts start with $10,000 each. One follows the frozen model, one follows the monthly trend filter, and one holds SPY. Starting November 30, 2026, TradeBo publishes each signal after the New York close and prices any resulting order at the next regular open. The [December 3 opening review](https://chencharl.github.io/Trade_bo/?opening=2026-12-03#lab-forward) shows what each account traded and how much of its lead or shortfall came from overnight prices and trading costs. [Forward-test rules and public receipts](docs/STRATEGY_SPY_FORWARD.md)

The VTI test uses the same frozen rules on VTI prices. Click a sale or buyback on the equity and drawdown charts to see the declines avoided, gains missed and net dollar difference against holding that ETF. Open its dated receipt to inspect the simulated fill. The weekly table shows which days contributed most to the gap and how much came from the ETF move, position and trading costs. [How the comparison works](docs/STRATEGY_ETF_FORWARD.md#daily-and-weekly-reviews)

[Private ETF options watch](docs/STRATEGY_OPTION_PLANS.md) · Track XLE, XLF and IWM signals on your Mac. See whether the ETF moved as expected and how time, volatility and the spread affected the option quote. Plans and alerts only.

## What happened with SPY?

From January 2022 through October 2026, a neural model spent 69 trading days in cash. On a $10,000 account it finished **$273.95 ahead of buy-and-hold** after simulated fees and slippage. Two exits in April 2025 added $2,707.11 to the final balance. The other 62 together gave back $2,433.16.

The model still had a deeper loss from its peak than SPY, and a monthly trend filter finished $414.07 ahead of it. Click either April exit on the chart to compare the portfolios over those exact trading days. The model weights were fixed before the final test.

## How much can each trade cost?

We replayed the same 64 exits while changing commission and slippage independently. At the original mix of one part commission to two parts slippage, the model’s lead disappeared at **1.10 bp per side against the trend filter** and **4.26 bp against holding SPY**. The original test charged 3 bp per side, between the two thresholds. One basis point is 0.01%.

With slippage held at 2 bp, even zero commission left the model behind trend. Against holding SPY, it could pay about 2.26 bp in commission before its advantage disappeared. [Change the two costs in Strategy Lab](https://chencharl.github.io/Trade_bo/#lab-spy-costs).

[![Two curves cross the zero-dollar line at 1.10 and 4.26 basis points. The original 3 bp test lies between them.](docs/spy-costs.png)](https://chencharl.github.io/Trade_bo/#lab-spy-costs)

## Explore the project

- **[Strategy Lab](https://chencharl.github.io/Trade_bo/#lab)** compares the model with three baselines. Its [monthly workbench](https://chencharl.github.io/Trade_bo/#lab-workbench) lets you try eight rules on your own data. The [2008 and 2020 replays](docs/STRATEGY_CRISIS_REPLAYS.md) examine when strategies cut exposure during those sell-offs.
- **[Atlas](https://chencharl.github.io/Trade_bo/)** lets you change a portfolio's allocation and simulate market shocks with illustrative assumptions.
- **[Research desk](docs/RESEARCH_DESK.md)** runs locally for reviewing holdings and paper trade plans.

Strategy Lab and Atlas run in your browser without an account. All trades shown here are simulations.

## Run locally

Use Node.js 22.12 or newer.

```sh
git clone https://github.com/Chencharl/Trade_bo.git
cd Trade_bo
npm ci
npm run dev
```

[Reproduce the SPY results](docs/STRATEGY_SPY_DAILY.md#reproduction) · [Development and tests](CONTRIBUTING.md) · [MIT license](LICENSE) · [Data and third-party notices](docs/THIRD_PARTY.md)

A personal project by [Chen Yang](https://github.com/Chencharl).
