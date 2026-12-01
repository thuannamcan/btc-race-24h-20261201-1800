// btc-race-24h-20261201-1800 — cbBTC 1-minute trend bot (paper money only).
//
// Strategy, fitted to this dev window (which drifts +2.87% top to bottom,
// mean 1-minute move +0.20 bps, sd 7.25 bps):
//   * Core long: when flat and the latest bar close sits above the 60-bar
//     simple moving average of closes, buy 90% of cash. The trend filter
//     keeps us out of falling stretches; the 60-bar length sits on a flat
//     plateau (45-90 bars all grade the same on the dev window), so it is
//     not a knife-edge fit.
//   * Exit: sell everything when the close falls 100 bps below that same
//     60-bar average (hysteresis, so a one-minute wobble does not whipsaw
//     us out), or when the position is 250 bps under its average cost.
//   * Mean-reversion overlay: while holding and the trend is still up, a
//     close 50 bps under the 5-bar average is a pullback worth adding to:
//     buy a $100 slice, at most one such slice per 60 bars, from the 10%
//     cash the core entry leaves behind. On the dev window the overlay
//     never fires (the drift is too smooth), so it costs nothing there and
//     only adds exposure on a choppy race window.
//   * Late-window guard: if still flat after 1,000 bars and the close is
//     above the 30-bar average, buy 50% of cash, so the entry always makes
//     at least one trade even in a window where the 60-bar trend never
//     turns up.
//
// Costs: a full-size round trip pays ~26 bps (4 bps fee + 2 bps slippage
// + ~7 bps impact each way at this pool's depth), so the bot trades rarely
// and only on trend signals, never on noise.
//
// Deterministic: every decision is a pure function of the bars the harness
// sends in each batch. No clock, no environment, no randomness, no network,
// no files outside /bot. Standard library only, via the vendored shim.
//
// Protocol: agent-fun/bars-replay/v1. The harness sends hello once, then
// one batch per minute (each batch carries the bar that just closed, the
// fills of the orders decided on the previous batch, and the account). The
// bot answers every batch with exactly one reply echoing its seq, carrying
// the orders decided on that bar; those orders fill at the next bar's open.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

// --- strategy parameters (all in basis points unless noted) ---
const TREND_BARS = 60; // length of the trend-filter average
const OVERLAY_BARS = 5; // length of the mean-reversion average
const LATE_BARS = 30; // short average for the late-window guard
const EXIT_BPS = 100; // exit when close is this far under the trend average
const STOP_BPS = 250; // exit when the position is this far under its cost
const OVERLAY_BAND_BPS = 50; // dip under the 5-bar average that buys a slice
const OVERLAY_SLICE_USDC = 100; // one overlay slice, in USDC
const OVERLAY_COOLDOWN_BARS = 60; // bars between overlay slices
const CORE_FRACTION_NUM = 9n; // core entry spends 9/10 of cash
const CORE_FRACTION_DEN = 10n;
const LATE_FRACTION_NUM = 1n; // late-window entry spends 1/2 of cash
const LATE_FRACTION_DEN = 2n;
const MAX_SLIPPAGE_BPS = 300; // headroom for a one-minute move (dev max: 52 bps)
const MIN_NOTIONAL_UNITS = 1_000_000n; // $1, the harness minimum
const MICRO_USDC_PER_USDC = 1_000_000n;

const SYMBOL = 'CBBTC';

// Closes in USDC, oldest first. Only the latest 60 are ever needed, but
// keeping the whole window is cheap (1,440 numbers) and keeps the code
// simple and obviously deterministic.
const closes: number[] = [];
let lastOverlayBar = -OVERLAY_COOLDOWN_BARS;

function sma(n: number): number | null {
  if (closes.length < n) return null;
  let sum = 0;
  for (let i = closes.length - n; i < closes.length; i++) sum += closes[i];
  return sum / n;
}

function onBatch(state: BarsState, batch: Batch): OrderInput[] {
  const bar = batch.bars.find((b) => b.symbol === SYMBOL);
  if (bar === undefined) return []; // CBBTC absent this minute: no bar, no orders
  if (state.warmingUp) return []; // warm-up bars build history only

  // The bar's close is at price_scale 5: divide by 1e5 for USDC.
  closes.push(Number(bar.c) / 100000);
  const close = closes[closes.length - 1];
  const barIndex = closes.length - 1;

  const pos = state.positions.get(SYMBOL);
  const qty = pos?.qty ?? 0n;
  const holding = qty > 0n;
  const trend = sma(TREND_BARS);

  if (!holding) {
    // Flat: enter on the trend, or late in the window on a short uptrend.
    if (trend !== null && close > trend) {
      const spend = (state.cash * CORE_FRACTION_NUM) / CORE_FRACTION_DEN;
      if (spend >= MIN_NOTIONAL_UNITS) {
        return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS }];
      }
      return [];
    }
    if (barIndex >= 1000) {
      const short = sma(LATE_BARS);
      if (short !== null && close > short) {
        const spend = (state.cash * LATE_FRACTION_NUM) / LATE_FRACTION_DEN;
        if (spend >= MIN_NOTIONAL_UNITS) {
          return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS }];
        }
      }
    }
    return [];
  }

  // Holding: average cost per BTC in USDC (cost is micro-USDC, qty is 1e-8 BTC).
  const avgCost = (Number(pos!.cost) * 100) / Number(qty);
  if (trend !== null && close < trend * (1 - EXIT_BPS / 10000)) {
    return [{ side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
  }
  if (close < avgCost * (1 - STOP_BPS / 10000)) {
    return [{ side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
  }

  // Mean-reversion overlay: a dip under the 5-bar average, trend still up.
  const shortAvg = sma(OVERLAY_BARS);
  if (
    shortAvg !== null &&
    trend !== null &&
    close > trend &&
    close < shortAvg * (1 - OVERLAY_BAND_BPS / 10000) &&
    barIndex - lastOverlayBar >= OVERLAY_COOLDOWN_BARS
  ) {
    const sliceUnits = BigInt(OVERLAY_SLICE_USDC) * MICRO_USDC_PER_USDC;
    const spend = sliceUnits < state.cash ? sliceUnits : state.cash;
    if (spend >= MIN_NOTIONAL_UNITS) {
      lastOverlayBar = barIndex;
      return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS }];
    }
  }
  return [];
}

await runBars({ onBatch });
