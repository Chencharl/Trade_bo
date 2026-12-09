# Waiting for a minute-close warning

Across 1,228 trading dates with real minute prices for both ETFs, the frozen model scored below 50% on 116 SPY dates and 107 VTI dates. The funds shared 99 breach dates. All observed breaches in this release predate the respective forward ledgers. Open the study to compare a wait, select a missed exit, and inspect its minute scores and confirmation prices expressed as returns. [Strategy Lab](https://chencharl.github.io/Trade_bo/#lab-minute)

![Minute wait comparisons and the two November 25 warning charts](etf-minute-wait-study.png)

The prospective comparison of the immediate and five-minute rules begins December 10, 2026. [Forward protocol and delivery](STRATEGY_FORWARD_MINUTE_ALERTS.md)

## What changed when the wait increased?

The table uses historical minute closes and independently reconstructed daily closing decisions. A closing exit requires the preceding daily decision to hold and the current daily decision to move to cash. A strategy that stays in cash does not generate another exit. SPY has 66 such exits and VTI has 65. The mean return is measured over confirmed low stretches, so each wait has its own sample of prices.

| Fund |      Wait | Confirmations | Quick recoveries filtered | Closing exits missed | Mean price change to confirmation | Confirmations at a lower price | Mean change among those declines |
| ---- | --------: | ------------: | ------------------------: | -------------------: | --------------------------------: | -----------------------------: | -------------------------------: |
| SPY  | Immediate |           475 |                         0 |               0 / 66 |                            0.000% |                              — |                                — |
| SPY  |     5 min |           222 |                       244 |               0 / 66 |                           +0.049% |                             48 |                          −0.102% |
| SPY  |    10 min |           174 |                       289 |               1 / 66 |                           +0.087% |                             41 |                          −0.133% |
| SPY  |    15 min |           144 |                       317 |               4 / 66 |                           +0.088% |                             36 |                          −0.155% |
| VTI  | Immediate |           473 |                         0 |               1 / 65 |                            0.000% |                              — |                                — |
| VTI  |     5 min |           219 |                       244 |               1 / 65 |                           +0.059% |                             51 |                          −0.107% |
| VTI  |    10 min |           169 |                       287 |               2 / 65 |                           +0.100% |                             40 |                          −0.119% |
| VTI  |    15 min |           139 |                       313 |               4 / 65 |                           +0.115% |                             29 |                          −0.147% |

On November 23, 2026, the first minute close at 09:31 ET already scored below 50% in both funds. At the 10-minute confirmation SPY was 1.06% lower and VTI was 0.99% lower than at 09:31. On April 10, 2023, VTI first closed below the cutoff at 16:00 ET. Even the immediate rule had no pre-bell warning, accounting for its one missed exit under the 5-minute rule. [November 23 replay](https://chencharl.github.io/Trade_bo/?minute=2026-11-23&period=history#lab-minute) · [April 10 replay](https://chencharl.github.io/Trade_bo/?minute=2023-04-10&period=history#lab-minute)

## What the forward receipts can establish

SPY has 1,645 observed minute closes before the recorded opening receipt and 1,085 after it. VTI has 663 before and 897 after. None scored below 50%. Neither ledger recorded a closing sale during the study window. This leaves the forward comparison without an exit on which to evaluate the three waits. Missing official closing signals remain unknown. The opening receipt uses its actual publication time, which can be hours after the bell. [Pinned forward ledgers](https://github.com/Chencharl/Trade_bo/tree/5879937ef08397cc6c3fac1a1287f4f5db83166f)

## Coverage and definitions

- **Population.** The first session is January 3, 2022, after the frozen predictor's final training label. The last is December 8, 2026, the last completed New York session when the study was collected. Of 1,238 exchange sessions, 1,228 have minute prices in both funds. Ten whole sessions between October 26 and November 6, 2026 have no coverage from these sources. The first available November 9 bar ended at 14:42 ET. The grid follows the NYSE calendar, including early closes. SPY has 476,789 observed minute closes and VTI has 476,492.
- **Prices and predictors.** Through October 23, 2026 the study uses the Syncster one-minute archive for each fund. The recent window uses Yahoo Finance regular-session one-minute bars. Bar starts are converted to bar ends. Each fund uses its own prices, daily opening and prior history. Historical daily Yahoo closes and ex-date distributions supply the frozen model's 126-session context. The forward period uses the locked seed, verified opening and ledger. The close decision comes from the daily close or recorded signal independently of the last minute print. A minute-close replay cannot see a breach that recovers inside the minute. [Minute archive and schema](https://huggingface.co/datasets/syncster-data/historical-market-data/tree/eff0dac55d843b3b83caec819efa213021a3e3e5) · [Model specification](STRATEGY_SPY_DAILY.md)
- **Low stretch.** A score strictly below 0.5 starts a stretch. Equality recovers it. Consecutive low minute closes can confirm once per wait. Five minutes requires six low closes spanning five elapsed minutes. Missing bars or a change in receipt availability restart the timer. An already-low first sample can start a timer. A missing beginning or ending leaves the full duration unknown. The last bar can settle a recovery, but an intraday alert must precede the closing bell.
- **Quick recovery.** Count a stretch as filtered if both boundaries are observed, it recovers within the specified wait and the rule never confirms. A gap cannot count as a quick recovery. A day can contain several stretches, including a quick recovery followed by a closing sale.
- **Missed exit.** Count at most once per ETF per day. Any qualifying pre-bell warning in the evaluated period covers that day's closing sale. An exit with no qualifying warning is a measured miss only if the pre-bell evaluation window is nonempty and complete. Missing coverage makes that result unknown and removes it from the assessable denominator. Pre-receipt counts are retrospective only and never cover an official exit.
- **Confirmation price.** For each qualifying stretch use the signed return from the first low bar in that continuous period to the bar that completes the wait, `confirmation close / first low close − 1`. The main table averages all confirmations. The expandable table shows the number and mean size of negative changes. These are sampled price moves, with no simulated fill or execution cost attached.

## Reproduce

The contract is `etf-minute-waits-2`. The index contains sources, input digests, counts and date filters. The browser loads the selected month's scored grid and event rows on demand. Raw market files stay in a local cache. A cached build uses one worker per ETF and runs inference in minute batches for each session. [Index and per-fund input digests](../public/research/minute-waits/index.json)

With the repository's forward dependencies and PyArrow installed in a Python 3.12 environment:

```bash
python -m pip install -r scripts/requirements-forward.txt pyarrow==19.0.1
git fetch origin forward-data
OPENBLAS_NUM_THREADS=1 python scripts/etf_minute_wait_study.py /path/to/chart-cache --output /tmp/minute-waits
diff -qr public/research/minute-waits /tmp/minute-waits
python scripts/verify_etf_minute_wait_study.py /path/to/chart-cache
python -m unittest discover -s tests -p test_etf_minute_wait_study.py
```

The generator downloads missing input files while the providers serve them. After minute history expires or a provider revises its data, exact reconstruction requires the cached inputs matching the published digests. The independent source audit checked the presence and price digest of every minute, all 2,015 immediate or delayed confirmation returns, and 7,090 scalar scores at historical session endpoints and warning boundaries. The offline test independently replays the published minute scores to verify counts and missed-exit classifications.
