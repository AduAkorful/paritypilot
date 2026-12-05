import { compareOutcomeRoutes, type OutcomeComparison } from "@paritypilot/domain";
import { tryQuoteOutcomeBuy } from "./leg-quote.js";

/**
 * Read-only: the two ways to back one outcome, sized to the same amount at risk, from one account snapshot
 * after accrual. No transaction is built or sent; a buy is always priced again from fresh chain state.
 */
export function compareOutcomeMarkets(markets: readonly (object | null)[], target: number, atRiskMicro: bigint, capitalCeilingMicro: bigint, observedAtUnix: number): OutcomeComparison {
  if (markets.length < 2 || markets.some(market => !market)) throw new Error("Every market account is required");
  return compareOutcomeRoutes((side, leg, input) => {
    const quote = tryQuoteOutcomeBuy(markets[leg]!, input, observedAtUnix, side);
    return quote ? { ok: true, quote: { input, expectedOutput: quote.expectedOutputMicro, minimumOutput: quote.minimumOutputMicro, fee: quote.feeMicro } } : { ok: false, reason: "unquotable" };
  }, markets.length, target, atRiskMicro, capitalCeilingMicro);
}
