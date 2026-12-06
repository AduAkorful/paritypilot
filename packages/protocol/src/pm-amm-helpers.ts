/**
 * pm-AMM market helpers: current state, approximate swap quotes in all 6 directions,
 * and batched market reads. Copy this file into your project.
 *
 * Why it exists: on-chain reserves are stored as of `lastAccrualTs`, and every
 * swap first accrues (liquidity decays as L_eff = L_0·√(T−t)). Quoting the
 * stored reserves against today's L_eff over-promises output by a few % on a
 * market that hasn't traded for a while, so a tight `minOutput` fails with
 * `SlippageExceeded (6007)`. `marketState()` reconstructs accrued reserves at `now`
 * the way the program does, and `quoteSwap()` approximates the program's swap
 * math, fee included; floating-point and execution-time differences remain.
 *
 * Deps: @pm-amm/sdk (math only), @solana/web3.js
 */
import { DEFAULT_SLIPPAGE_BPS } from "@paritypilot/domain";
import type { PublicKey } from "@solana/web3.js";
import type { MarketAccount, PmAmmClient, SwapDirection } from "@pm-amm/sdk";
import { capitalPhi, i80f48ToNumber, phi, phiInv } from "@pm-amm/sdk/math";

const FEE_BPS = 200; // 2% on the USDC leg; YES<->NO is free
const Z_CLAMP = 5.9; // the program clamps the sell-side z to ±5.9

export interface MarketState {
  /** YES / NO reserves reconstructed for `now` (raw 6-dp units). */
  x: number;
  y: number;
  lEff: number;
  /** YES price in [0, 1] (the winning side once resolved). */
  price: number;
  secondsLeft: number;
  expired: boolean;
  resolved: boolean;
  /** Market.winningSide: 0 = unresolved, 1 = YES, 2 = NO. */
  winner: "yes" | "no" | null;
}

const nowSecs = () => Math.floor(Date.now() / 1000);

// Sizing a basket quotes the same market at the same second hundreds of times. The state depends only on
// the decoded account and `now`, so the last one per account is kept; decoding its fixed-point fields was
// a third of all pricing time. The returned object is shared: treat it as read-only.
const stateCache = new WeakMap<MarketAccount, { now: number; state: MarketState }>();

/** State of a market as the program would see it at `now` (after accrual). */
export function marketState(m: MarketAccount, now = nowSecs()): MarketState {
  const cached = stateCache.get(m);
  if (cached && cached.now === now) return cached.state;
  const state = computeMarketState(m, now);
  stateCache.set(m, { now, state });
  return state;
}

function computeMarketState(m: MarketAccount, now: number): MarketState {
  const endTs = m.endTs.toNumber();
  const lastTs = m.lastAccrualTs.toNumber();
  const lZero = i80f48ToNumber(m.lZero);
  const secondsLeft = Math.max(endTs - now, 0);
  const lEff = lZero * Math.sqrt(Math.max(endTs - now, 1));
  const lLast = lZero * Math.sqrt(Math.max(endTs - lastTs, 1));
  let x = i80f48ToNumber(m.reserveYes);
  let y = i80f48ToNumber(m.reserveNo);
  // The program recomputes reserves from the old price, not by scaling stored
  // reserves. Those differ when the stored reserves are off the invariant.
  if (!m.resolved && now > lastTs && !m.totalLpShares) throw new Error("missing liquidity shares: accrued quote unavailable");
  if (!m.resolved && now > lastTs && lLast > 0 && !m.totalLpShares.isZero()) {
    if (secondsLeft === 0) { x = 0; y = 0; }
    else {
      const rawU = (y - x) / lLast;
      const rawPrice = capitalPhi(rawU);
      const u = rawPrice < 0.0001 ? phiInv(0.0001) : rawPrice > 0.9999 ? phiInv(0.9999) : rawU;
      const common = u * capitalPhi(u) + phi(u);
      x = lEff * (common - u);
      y = lEff * common;
    }
  }
  const winner = m.winningSide === 1 ? "yes" : m.winningSide === 2 ? "no" : null;
  const price = winner ? (winner === "yes" ? 1 : 0) : lEff > 0 ? capitalPhi((y - x) / lEff) : 0.5;
  return {
    x,
    y,
    lEff,
    price,
    secondsLeft,
    expired: secondsLeft === 0,
    resolved: m.resolved,
    winner,
  };
}

// ---- the pm-AMM curve: x = L(uΦ(u)+φ(u)−u), y = L(uΦ(u)+φ(u)), u = (y−x)/L ----

const base = (u: number) => u * capitalPhi(u) + phi(u);
const baseMinusU = (u: number) => base(u) - u;
const clampZ = (z: number) => Math.max(-Z_CLAMP, Math.min(Z_CLAMP, z));

/** Solve f(u) = target on [-40, 40] by bisection, down to two neighbouring doubles. */
function bisect(f: (u: number) => number, target: number, increasing: boolean, lo = -40, hi = 40): number {
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    // Once the midpoint is one of the bounds the interval is two neighbouring doubles: this step settles
    // it and every later one would repeat it, so stopping here returns exactly what all 200 steps would.
    const settled = mid === lo || mid === hi;
    const v = f(mid);
    if (increasing ? v < target : v > target) lo = mid;
    else hi = mid;
    if (settled) break;
  }
  return (lo + hi) / 2;
}

const NEWTON_STEPS = 12;
// Half-width of the bracket put around Newton's answer, relative to its size: a few hundred doubles.
const BRACKET = 2 ** -44;
const BRACKET_GROWTH = 64;
const BRACKET_ATTEMPTS = 3;
const SETTLED = 2 ** -46;

/**
 * Solve base(u) = target (minusU false) or base(u) − u = target (minusU true).
 *
 * Bisecting [-40, 40] takes about sixty curve evaluations, and sizing a basket solves this thousands of times
 * per market. The answer is always close to where the market already sits, so Newton's method from there gets
 * within a few doubles in a handful of steps. Bisection then finishes inside a bracket that is checked on both
 * sides first, which ends on the same pair of neighbouring doubles the full search ends on. Anything unexpected
 * falls back to the full search.
 */
function solveU(target: number, minusU: boolean, guess: number): number {
  const f = minusU ? baseMinusU : base;
  let u = Number.isFinite(guess) ? Math.max(-40, Math.min(40, guess)) : 0;
  for (let i = 0; i < NEWTON_STEPS; i++) {
    const cdf = capitalPhi(u);
    // d/du (uΦ(u) + φ(u)) = Φ(u), so the slopes are Φ(u) and Φ(u) − 1.
    const slope = minusU ? cdf - 1 : cdf;
    const value = minusU ? u * cdf + phi(u) - u : u * cdf + phi(u);
    const next = u - (value - target) / slope;
    if (!Number.isFinite(next)) return bisect(f, target, !minusU);
    const moved = Math.abs(next - u);
    u = Math.max(-40, Math.min(40, next));
    if (moved <= Math.max(Math.abs(u), 1) * SETTLED) break;
  }
  let width = Math.max(Math.abs(u), 1) * BRACKET;
  for (let attempt = 0; attempt < BRACKET_ATTEMPTS; attempt++, width *= BRACKET_GROWTH) {
    const lo = Math.max(-40, u - width), hi = Math.min(40, u + width);
    const below = f(lo), above = f(hi);
    // The same sides bisection keeps: lo is short of the target, hi has reached it.
    if (minusU ? below > target && !(above > target) : below < target && !(above < target)) return bisect(f, target, !minusU, lo, hi);
  }
  return bisect(f, target, !minusU);
}
const xFromY = (y: number, L: number, guess: number) => y - L * solveU(y / L, false, guess);
const yFromX = (x: number, L: number, guess: number) => x + solveU(x / L, true, guess) * L;

/** Gross curve output for `dIn` (raw units, after the input fee). */
function curveOut(s: MarketState, dir: SwapDirection, dIn: number): number {
  const { x, y, lEff: L } = s;
  const here = (y - x) / L;
  switch (dir) {
    case "usdcToYes":
      return dIn + (x - xFromY(y + dIn, L, here));
    case "usdcToNo":
      return dIn + (y - yFromX(x + dIn, L, here));
    case "yesToUsdc":
      return y - L * base(clampZ((y - x - dIn) / L));
    case "noToUsdc": {
      const z = clampZ((y - x + dIn) / L);
      return x - L * (base(z) - z);
    }
    case "yesToNo":
      return y - yFromX(x + dIn, L, here);
    case "noToYes":
      return x - xFromY(y + dIn, L, here);
  }
}

export interface SwapQuote {
  /** What the user receives, raw 6-dp units (net of the 2% fee). */
  out: number;
  /** Fee charged on the USDC leg, raw units. */
  fee: number;
  /** out / amountIn. */
  avgPrice: number;
}

/**
 * Approximate quote for `client.send.swap(market, direction, amountIn, minOutput)`.
 * `amountIn` in raw 6-dp units (5_000_000 = 5 mUSDC or 5 tokens).
 */
export function quoteSwap(
  m: MarketAccount,
  direction: SwapDirection,
  amountIn: number,
  now = nowSecs(),
): SwapQuote {
  const s = marketState(m, now);
  if (s.resolved || s.expired) throw new Error("market is resolved or expired: no swaps");
  const usdcIn = direction === "usdcToYes" || direction === "usdcToNo";
  const usdcOut = direction === "yesToUsdc" || direction === "noToUsdc";
  const feeIn = usdcIn ? Math.floor((amountIn * FEE_BPS) / 10_000) : 0;
  const gross = Math.max(Math.floor(curveOut(s, direction, amountIn - feeIn)), 0);
  const feeOut = usdcOut ? Math.floor((gross * FEE_BPS) / 10_000) : 0;
  const out = gross - feeOut;
  return { out, fee: feeIn + feeOut, avgPrice: amountIn > 0 ? out / amountIn : 0 };
}

/** `minOutput` for a swap with `slippageBps` tolerance (default 1%). */
export function minOutput(q: SwapQuote, slippageBps = DEFAULT_SLIPPAGE_BPS): number {
  return Math.floor((q.out * (10_000 - slippageBps)) / 10_000);
}

/**
 * Read many markets in ONE RPC call (the public devnet RPC rate-limits hard).
 * Returns null for addresses that aren't markets.
 */
export async function fetchMarkets(
  client: PmAmmClient,
  pdas: PublicKey[],
): Promise<(MarketAccount | null)[]> {
  // The typed AccountFetcher doesn't expose fetchMultiple; the Anchor one does.
  const ns = client.program.account as unknown as {
    market: { fetchMultiple(a: PublicKey[]): Promise<(MarketAccount | null)[]> };
  };
  return ns.market.fetchMultiple(pdas);
}
