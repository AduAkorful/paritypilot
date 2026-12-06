import type { MarketAccount } from "@pm-amm/sdk";
import { compareBasketSizes, supportedOutcomeCount, type Strategy, type LegQuoter } from "@paritypilot/domain";
import { marketState, quoteSwap, minOutput } from "./pm-amm-helpers.js";
/** Read-only hypothetical quotes after accrual; no transaction is built or sent. */
export function analyzeMarketSizes(markets: readonly (object | null)[], budgets: readonly bigint[], slippageBps: number, strategy: Strategy, observedAtUnix: number, nowUnix: number) {
  if (!supportedOutcomeCount(markets.length) || markets.some(m => !m)) throw new Error("One market account per outcome is required");
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > 100) throw new Error("Slippage must be between 0 and 100 basis points");
  const factory = (direction: Strategy): LegQuoter => (leg, input) => {
    try {
      if (input <= 0n || input > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error();
      const account = markets[leg] as MarketAccount;
      const state = marketState(account, observedAtUnix);
      if (account.totalLpShares.isZero() || !Number.isFinite(state.lEff) || state.lEff <= 0) throw new Error();
      const q = quoteSwap(account, direction === "yes" ? "usdcToYes" : "usdcToNo", Number(input), observedAtUnix);
      const floor = minOutput(q, slippageBps);
      if (![q.out, q.fee, floor].every(n => Number.isSafeInteger(n) && n >= 0)) throw new Error();
      return { ok: true, quote: { input, expectedOutput: BigInt(q.out), minimumOutput: BigInt(floor), fee: BigInt(q.fee) } };
    } catch { return { ok: false, reason: "unquotable" }; }
  };
  return compareBasketSizes(factory, markets.length, budgets, strategy, observedAtUnix, nowUnix);
}
