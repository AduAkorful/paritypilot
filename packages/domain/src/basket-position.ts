import { calculateBasketExposure, type BasketExposure } from "./exposure.js";
import { reconcileHoldings, type LedgerProjection, type ObservedHolding } from "./ledger.js";
import { musdc } from "./surplus.js";
import { supportedOutcomeCount } from "./outcomes.js";

/** A basket receives only its FIFO lots after the whole wallet mint reconciles. */
export function basketPosition(basketId: string, legs: Array<{ market: string; mint: string; projection: LedgerProjection; throughSlot: bigint; observation?: ObservedHolding }>, strategy: "yes" | "no" = "no") {
  if (!basketId || !supportedOutcomeCount(legs.length) || new Set(legs.map(l => l.market)).size !== legs.length) throw new Error("Invalid basket position");
  const sameSlot = legs.every(l => l.observation) && new Set(legs.map(l => l.observation?.slot)).size === 1;
  const holdings = legs.map(leg => {
    const observed = leg.observation;
    const reconciliation = observed?.mint === leg.mint ? reconcileHoldings(leg.projection, [observed], leg.throughSlot)[0] : null;
    const matched = sameSlot && reconciliation?.status === "matched";
    const lots = leg.projection.lots.filter(l => l.basketId === basketId && l.mint === leg.mint);
    const quantity = matched ? { amount: lots.reduce((sum, l) => sum + l.quantity.amount, 0n), decimals: 6 as const, symbol: "OUTCOME" } : null;
    return {
      market: leg.market, mint: leg.mint, observedSlot: observed?.slot ?? null,
      status: matched ? "matched" : "unavailable",
      noTokens: strategy === "no" ? quantity : null,
      yesTokens: strategy === "yes" ? quantity : null,
      remainingCost: matched && lots.every(l => l.remainingCost !== null) ? musdc(lots.reduce((sum, l) => sum + l.remainingCost!.amount, 0n)) : null,
    };
  });
  const exposure = calculateBasketExposure(holdings, strategy);
  return { coverage: "provided_receipts_only", holdings, exposure, visualization: exposureVisualization(exposure), liquidationValue: null };
}

/** Display-only proportional widths; unknown outcomes must never be drawn as zero. */
export function exposureVisualization(exposure: BasketExposure) {
  const payouts = exposure.outcomes.map(row => row.estimatedPayout?.amount ?? null);
  if (payouts.some(amount => amount === null)) return { available: false as const, bars: [] };
  const maximum = payouts.reduce<bigint>((max, amount) => amount! > max ? amount! : max, 0n);
  return { available: true as const, bars: exposure.outcomes.map((row, index) => ({ winningMarket: row.winningMarket, widthPercent: maximum === 0n ? 0 : Number(payouts[index]! * 10000n / maximum) / 100 })) };
}
