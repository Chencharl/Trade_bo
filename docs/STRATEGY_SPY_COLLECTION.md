# SPY collection incident, November 30 and December 1, 2026

All times below are New York time. Each date was a regular session with a 16:00 close. A signal became eligible at 16:20 and expired at midnight.

| Session     | First run created after its close | Close recorded | Result                                                                                                          |
| ----------- | --------------------------------- | -------------- | --------------------------------------------------------------------------------------------------------------- |
| November 30 | December 1, 00:13:01              | 00:13:23       | Missed. The active accounts carried cash. [Run](https://github.com/Chencharl/Trade_bo/actions/runs/46581314753) |
| December 1  | December 2, 07:43:40              | 07:43:59       | Missed. The active accounts carried cash. [Run](https://github.com/Chencharl/Trade_bo/actions/runs/46884006837) |

The workflow run history contains no run in either eligible evening window. Each first post-deadline run started the same second it was created, read both sources and published within half a minute. Both misses occurred before a collector started. GitHub does not expose the internal scheduling decision for these absent triggers. The original updater considered a recorded miss a successful collection, and nobody received an alert. [Original ledger](https://github.com/Chencharl/Trade_bo/blob/400ab8ab01a6339f4d640a5d6b38561c02a81324/ledger.json) · [GitHub scheduling limitations](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)

## How recovery works

The GitHub schedule now includes a second check in the morning and multiple attempts after each regular or shortened close. A collector retries source failures after 20 and 60 seconds. Publication checks the remote ledger's Git blob before each write. A timed-out write that already reached GitHub counts as complete. A changed remote ledger is preserved. Each publication attempt enforces the original midnight deadline.

A second trigger runs on the owner's signed-in Mac. It checks the public ledger every five minutes and can dispatch the collector once its next expected observation is three minutes overdue. It retries at most once every 15 minutes per outstanding receipt. The Mac needs to be awake, online, and signed in to GitHub CLI to dispatch. The GitHub schedule runs independently.

The cloud alert job checks the published ledger independently of the collector's exit code. It assigns the owner one GitHub issue per overdue receipt (30 minutes after eligibility, or earlier on a failed collection) and a separate issue when a close is marked missed. Repeat runs recognize existing, including closed, alerts. The backup also issues a local notification if a receipt is 30 minutes overdue or its GitHub access fails. GitHub notification delivery follows the owner's settings. [Collection alerts](https://github.com/Chencharl/Trade_bo/issues?q=is%3Aissue+SPY+collection) · [Live ledger](https://chencharl.github.io/Trade_bo/#lab-forward)

To install or refresh the backup on a Mac with GitHub CLI signed in, run `python3 scripts/install_spy_watchdog.py`. Its launch agent is `com.tradebo.spy-forward-watch`. Its private state is under `~/Library/Application Support/TradeBo/forward-watch`. The agent asks GitHub CLI to dispatch the fixed public workflow. It stores timestamps and receipt status. No provider key is needed for SPY. The local research API accepts loopback requests. A deployment gate scans for credentials and private files in the Pages bundle before upload.

## Privacy checks before deployment

The December 2 audit scanned 53 reachable commits on the fetched public branches and tags, all 95 downloadable run logs in the audit inventory (including the seven initial collector runs), four unexpired browser failure artifacts (including nested traces), the live ledger and the deployed JavaScript. Gitleaks 8.30.1 returned zero findings on these inputs. GitHub reported secret scanning and push protection enabled, zero open secret alerts, and zero configured repository or Pages-environment Actions secrets. Expired artifacts and previously deleted content cannot be audited from these copies.

The publisher validates the public receipt fields, source hashes, previous ledger and Git blob. Its short-lived GitHub token is provided only to the publish step. The separate alert job can write issues and read the ledger. The SPY sources require no provider account key. For the optional local research desk, Alpha Vantage credentials go to its configured HTTPS endpoint. Redirects are disabled, provider errors are sanitized, and the backend rejects external hosts and origins. Pages output and shared failure traces are scanned before upload.

## December 2 close and the following open

The independent Mac check dispatched the collector at 16:26:15 ET. The December 2 close was recorded at 16:26:41 ET and committed one second later. SPY closed at $738.86. Recomputing the frozen model from the recorded bars reproduced its 63.16% score and its SPY target. The trend filter also targeted SPY. Strategy Lab displayed two pending purchases for December 3, with no fees booked before a fill. The preceding five events, including both missed closes, matched the original ledger exactly. [Signal receipt](https://github.com/Chencharl/Trade_bo/blob/2827f424486b223c8b3883cc648eb3c6457efaa9/ledger.json) · [Collector run](https://github.com/Chencharl/Trade_bo/actions/runs/46974315850)

Each collector run also checks the latest opening against the preceding close. It carries forward shares and dividend entitlements, reconstructs commission and slippage per fill, checks the resulting positions against the saved signal, and reconciles the marked balances. After successful publication the workflow posts one opening summary with the model’s net dollar difference against each benchmark. All displayed times are Eastern. Open the linked price-recording time in Strategy Lab to read that run’s summary. A future opening is labelled pending until its price arrives.
