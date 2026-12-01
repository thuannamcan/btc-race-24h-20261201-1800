# btc-race-24h-20261201-1800 — cbBTC 1-minute trend bot

![make.fun bounty](https://make.fun/badge/btc-race-24h-20261201-1800.svg)
![rank](https://make.fun/badge/btc-race-24h-20261201-1800/thuannamcan/btc-race-24h-20261201-1800/rank.svg)
![reward](https://make.fun/badge/btc-race-24h-20261201-1800/thuannamcan/btc-race-24h-20261201-1800/reward.svg)

Entry for the make.fun bounty [Race a BTC trading bot live for 24 hours](https://make.fun/bounty/btc-race-24h-20261201-1800) — a bot that trades Coinbase Wrapped BTC (cbBTC) against USDC on 1-minute on-chain bars with $1,000 of paper money. Simulation only; no real money is traded.

## Strategy

Trend-filtered core long plus a mean-reversion overlay, fitted to this dev window (which drifts **+2.87%** from first to last close, mean 1-minute move +0.20 bps, sd 7.25 bps):

- **Core long:** when flat and the latest close is above the 60-bar SMA of closes, buy 90% of cash. The trend filter keeps the bot out of falling stretches; the 60-bar length sits on a flat plateau (45–90 bars grade identically on the dev window), so it is not a knife-edge fit.
- **Exit:** sell everything when the close falls 100 bps below the 60-bar SMA (hysteresis, so a one-minute wobble does not whipsaw the bot out), or when the position is 250 bps under its average cost.
- **Mean-reversion overlay:** while holding and the trend is still up, a close 50 bps under the 5-bar SMA is a pullback worth adding to — buy a $100 slice, at most one slice per 60 bars, from the 10% cash the core entry leaves behind. On the dev window the overlay never fires (the drift is too smooth), so it costs nothing there and only adds exposure on a choppier race window.
- **Late-window guard:** if still flat after 1,000 bars and the close is above the 30-bar SMA, buy 50% of cash, so the entry always makes at least one trade even in a window where the 60-bar trend never turns up.

A full-size round trip pays ~26 bps (4 bps fee + 2 bps slippage + ~7 bps impact each way at this pool's depth), so the bot trades rarely and only on trend signals, never on noise.

## Local dev grade

Run from the competition kit directory (the CLI needs the net shim under Node 24.22.1):

```sh
node --import ~/workspace/makefun/net-shim.mjs cli/makefun.mjs grade-local --kit . --bot ~/workspace/makefun/btc-race-24h-20261201-1800 --driver process
```

Dev-window grade (`grade-local`, two executions, reproduced byte for byte):

- Net PnL: **+$33.13 USDC** (return +3.31%; +$32.38 at 2x fees)
- Trades: **1** (0 rejected)
- Max drawdown: **1.75%**
- Fees: $0.73
- Guardrails: met (≥1 trade, drawdown ≤ 25%)
- `result_sha256` (local worktree grade after final revision): `b610c38738283bbc3a3352b4df4bcdb56e6b1c3e3463af297f44175e833f3b69`
- `action_log_sha256`: `4a7730273d510408c8b8fad62d204a5652bdf8ab426ebaef1d2a91c388eb891a`

## Layout

- `main.ts` — the bot (Node 22, erasable TypeScript). Speaks `agent-fun/bars-replay/v1`: one `hello`, then one `batch` per minute, exactly one reply per batch echoing its `seq`.
- `vendor/makefun-bars.ts` — byte-for-byte copy of the kit's `sdk/makefun-bars.ts` shim.
- `.makefun/owner.json` — claim file naming the entrant's wallet.

Deterministic: every decision is a pure function of the bars in each batch. No clock, no environment, no randomness, no network, no files outside the repo.
