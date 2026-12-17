# ETF options watch

A private planning page for buying calls or puts and reviewing when to sell to close. The inbox follows ten US ETFs. The app never opens a position, simulates a fill or sends an order. The rules are research hypotheses. No options return or predictive accuracy has been established.

![Local planning screen with generated candles, in Chinese](option-plans.png)

## Open the page

Run `npm ci` and `npm run build`. On macOS with Python and uv, run `python3 scripts/install_option_plans.py`. Open [the local watch](http://127.0.0.1:8786/#lab-options). The same local server includes a link from Strategy Lab. Re-run the installer after building updates. To stop automatic startup, use `python3 scripts/install_option_plans.py --remove`. It retains the local database.

For a foreground session with the dependencies from `scripts/requirements-forward.txt`, run `python3 scripts/option_server.py`. The UI is in Chinese. Enable browser notifications under **提醒中心**. They require permission and an open page. Mac background alerts are a separate opt-in using local script notifications. Delivery depends on the machine being awake, system settings, network connectivity and data availability. Both channels can notify for the same event. The web page checks the inbox every 12 seconds. A displayed alert does not confirm OS delivery.

## What triggers a review?

Protocol `etf-option-watch-1` is separate from the frozen SPY and VTI trial. It monitors SPY, VTI, QQQ, IWM, SMH, XLF, XLV, XLE, TLT and GLD. Correlated funds can trigger together. They do not represent independent evidence.

- **Plan.** After the NYSE close plus 30 minutes, the service prepares the next session. Freeze the first valid Yahoo Finance daily snapshot, including its retrieval time. Prices are unadjusted and may differ from earlier forward receipts. Require 50 consecutive exchange dates and positive volume. Exclude series with a reported split in the window. Distributions can still move the underlying.
- **Direction.** Watch a call when close > 20-day simple average > 50-day simple average. Reverse both inequalities for a put. Otherwise wait. The breakout is one cent beyond the five-session high or low rounded to cents. ATR14 is the arithmetic mean of 14 true ranges. Each uses the largest of the high-low range and absolute moves from the previous close to either extreme.
- **Entry review.** Use the underlying, from the breakout through half an ATR beyond it, inclusive. A move further away prompts a warning against chasing. One event per symbol, session and reason. These prompts require separate contract review. They do not verify a tradable option.
- **Timing.** The first check is 09:35 ET. The last check is five minutes before the regular or early close. Only the most recent completed positive-volume five-minute bar qualifies. Its feed clock must reach the end of the bar and receipt must occur less than 90 seconds later. Retry missing requests about every 15 seconds while eligible. A missed check has no price, and a sleeping machine can miss whole windows. No reconstruction or intrabar stop is implied.
- **Exit review.** Save independent underlying levels with the actual side, expiration and strike using **设置卖出平仓提醒**. One exit watch per ETF suppresses new entry reviews for it. Suggested levels are one ATR against the breakout and two ATR in its direction. Check the first qualifying bar after saving. The time review occurs 30 minutes before the fifth session closes, counting the planned session as day one, or with 14 calendar days left, whichever condition occurs first. The first reason stays visible until removal or expiry. Remove a watch manually after exit.

## Review a contract

Enter fresh broker quotes yourself. The page cannot verify a contract listing, quote age, volatility, liquidity or adjusted multiplier. Standard ETF contracts generally cover 100 shares. Adjusted contracts can differ. [OCC specifications](https://www.theocc.com/clearance-and-settlement/clearing/etf-options)

For one standard long contract, cost is 100 times the ask plus opening fee. Expiry break-even adds cost divided by 100 to the call strike or subtracts it from the put strike. Closing fees, exercise costs and taxes are excluded. The filters flag a spread above 10% of midpoint, expiry outside 30–60 calendar days from the plan date or a cost above the entered budget. These research settings have no tested performance advantage. An underlying exit level cannot cap the loss on an option. Time decay and changes in volatility can cause losses even when direction is correct. A buyer can lose the full premium and fees. An in-the-money option can be exercised automatically. [FINRA options guide](https://www.finra.org/investors/investing/investment-products/options)

The API listens on loopback. Quote and budget inputs stay in page memory. Saved levels, instrument, expiry, strike, settings, daily snapshots and alerts remain in the local SQLite file. Yahoo receives the fixed ETF symbols. No private data goes to GitHub. Avoid sharing a computer account with untrusted local users. The [rule tests](../tests/test_option_plans.py) and [browser checks](../tests/browser/option-plans.spec.ts) use generated fixtures.
