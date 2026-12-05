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

/** Solve base(u) = t (base is increasing) by bisection. */
function solveU(f: (u: number) => number, target: number, increasing: boolean): number {
  let lo = -40;
  let hi = 40;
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
const xFromY = (y: number, L: number) => y - L * solveU(base, y / L, true);
const yFromX = (x: number, L: number) => {
  const u = solveU((v) => base(v) - v, x / L, false);
  return x + u * L;
};

/** Gross curve output for `dIn` (raw units, after the input fee). */
function curveOut(s: MarketState, dir: SwapDirection, dIn: number): number {
  const { x, y, lEff: L } = s;
  const clampZ = (z: number) => Math.max(-Z_CLAMP, Math.min(Z_CLAMP, z));
  switch (dir) {
    case "usdcToYes":
      return dIn + (x - xFromY(y + dIn, L));
    case "usdcToNo":
      return dIn + (y - yFromX(x + dIn, L));
    case "yesToUsdc":
      return y - L * base(clampZ((y - x - dIn) / L));
    case "noToUsdc": {
      const z = clampZ((y - x + dIn) / L);
      return x - L * (base(z) - z);
    }
    case "yesToNo":
      return y - yFromX(x + dIn, L);
    case "noToYes":
      return x - xFromY(y + dIn, L);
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
