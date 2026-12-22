// Harbor Lantern Rotation — hourly Solana bars, long-only, deterministic.
// Idea: in a 72-hour final window the edge is not prediction, it is exposure
// control. Every 12 bars we rank the universe by a volatility-penalised
// blend of 12h and 36h log momentum, keep only names whose short trend
// agrees with the longer one, and scale total exposure by market breadth
// (how many names are rising at all). Top-3 names get capped weights,
// a trailing stop cuts any position that gives back 9% from its peak,
// and a portfolio drawdown brake halves exposure after a 6% fall.
// Rebalancing only on drift keeps fee+slippage drag (15 bps round trip
// per leg) far below the momentum being harvested.
import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, OrderInput } from './vendor/makefun-bars.ts';

const REBALANCE_EVERY = 12;     // bars between rotation reviews (dev: halving churn cut fees)
const MAX_NAMES = 3;
const CAP = 0.24;               // per-name weight cap (harness cap 25%)
const TRAIL = 0.09;             // trailing stop from position peak
const BRAKE_DD = 0.06;          // portfolio drawdown that halves exposure
const MIN_TRADE_USDC = 25;

const history = new Map<string, number[]>();
const peaks = new Map<string, number>();
let peakEquity = 0;
let lastReview = -999;

function logRet(hist: number[], bars: number): number {
  if (hist.length <= bars) return 0;
  return Math.log(hist[hist.length - 1] / hist[hist.length - 1 - bars]);
}

function vol(hist: number[], bars: number): number {
  if (hist.length < 3) return 0.02;
  const n = Math.min(bars, hist.length - 1);
  let mean = 0;
  const rets: number[] = [];
  for (let i = hist.length - n; i < hist.length; i++) {
    const r = Math.log(hist[i] / hist[i - 1]);
    rets.push(r); mean += r;
  }
  mean /= rets.length;
  let v = 0;
  for (const r of rets) v += (r - mean) * (r - mean);
  return Math.sqrt(v / rets.length) || 0.001;
}

await runBars({
  onBatch(state: BarsState, batch): OrderInput[] {
    for (const bar of batch.bars) {
      const sym = state.symbols.get(bar.symbol);
      if (!sym) continue;
      const price = Number(BigInt(bar.c)) / 10 ** sym.price_scale;
      if (!(price > 0)) continue;
      const hist = history.get(bar.symbol) ?? [];
      hist.push(price);
      if (hist.length > 96) hist.shift();
      history.set(bar.symbol, hist);
    }
    if (state.warmingUp) return [];

    const equity = Number(state.equity) / 1e6;
    if (equity > peakEquity) peakEquity = equity;
    const orders: OrderInput[] = [];
    const held = new Map<string, { qty: bigint; value: number; price: number }>();
    for (const [symbol, pos] of state.positions) {
      const hist = history.get(symbol);
      const price = hist?.[hist.length - 1] ?? 0;
      held.set(symbol, { qty: pos.qty, value: Number(state.value(symbol, pos.qty)) / 1e6, price });
    }

    // Trailing stops run every bar, independent of the rotation clock.
    const stopped = new Set<string>();
    for (const [symbol, h] of held) {
      const peak = Math.max(peaks.get(symbol) ?? h.price, h.price);
      peaks.set(symbol, peak);
      if (peak > 0 && h.price < peak * (1 - TRAIL)) {
        orders.push({ side: 'sell', symbol, qty: h.qty, max_slippage_bps: 300 });
        stopped.add(symbol);
        peaks.delete(symbol);
      }
    }

    const seq = state.seq - state.warmupBars;
    const needWarm = [...history.values()].some((h) => h.length < 13);
    if (needWarm && seq < 12) return orders;
    if (seq - lastReview < REBALANCE_EVERY && lastReview >= 0) return orders;
    lastReview = seq;

    // Score the universe.
    const scored: { symbol: string; score: number; rising: boolean }[] = [];
    for (const symbol of state.symbols.keys()) {
      const hist = history.get(symbol);
      if (!hist || hist.length < 13) continue;
      const fast = logRet(hist, 12);
      const slow = logRet(hist, Math.min(36, hist.length - 1));
      const v = vol(hist, 24);
      const agree = fast > 0 && slow > 0 ? 1 : fast > 0 ? 0.35 : 0;
      const score = agree * (0.65 * fast + 0.35 * slow) / (1 + 14 * v);
      scored.push({ symbol, score, rising: fast > 0 });
    }
    if (!scored.length) return orders;
    scored.sort((a, b) => b.score - a.score);
    const breadth = scored.filter((s) => s.rising).length / scored.length;

    // Exposure: full when breadth is strong, defensive when it is not.
    let exposure = breadth >= 0.7 ? 0.72 : breadth >= 0.45 ? 0.52 : breadth >= 0.3 ? 0.3 : 0.12;
    if (peakEquity > 0 && equity < peakEquity * (1 - BRAKE_DD)) exposure *= 0.5;

    const picks = scored.filter((s) => s.score > 0).slice(0, MAX_NAMES);
    const targets = new Map<string, number>();
    if (picks.length) {
      const total = picks.reduce((a, p) => a + p.score, 0) || 1;
      for (const p of picks) {
        targets.set(p.symbol, Math.min(CAP, exposure * (0.45 / picks.length + 0.55 * p.score / total)));
      }
    }

    // Sell down anything above target (or no longer picked).
    for (const [symbol, h] of held) {
      if (stopped.has(symbol)) continue;
      const target = (targets.get(symbol) ?? 0) * equity;
      const excess = h.value - target;
      if (excess > Math.max(MIN_TRADE_USDC, 0.03 * equity) && h.value > 0) {
        const frac = Math.min(1, excess / h.value);
        const qty = frac >= 0.999 ? h.qty : (h.qty * BigInt(Math.floor(frac * 1e6))) / 1000000n;
        if (qty > 0n) orders.push({ side: 'sell', symbol, qty, max_slippage_bps: 300 });
      }
    }
    // Buy up to target with cash on hand (sell proceeds land next bar).
    let cash = Number(state.cash) / 1e6;
    for (const [symbol, weight] of targets) {
      if (stopped.has(symbol)) continue;
      const have = held.get(symbol)?.value ?? 0;
      const want = weight * equity - have;
      if (want <= Math.max(MIN_TRADE_USDC, 0.02 * equity)) continue;
      const room = Number(state.weightRoom(symbol)) / 1e6;
      const spend = Math.min(want, room, cash * 0.98);
      if (spend < MIN_TRADE_USDC) continue;
      orders.push({
        side: 'buy', symbol,
        notional_quote_units: BigInt(Math.floor(spend * 1e6)),
        max_slippage_bps: 300,
      });
      cash -= spend;
      const hist = history.get(symbol);
      if (hist?.length && !peaks.has(symbol)) peaks.set(symbol, hist[hist.length - 1]);
    }
    return orders.slice(0, 16);
  },
});
