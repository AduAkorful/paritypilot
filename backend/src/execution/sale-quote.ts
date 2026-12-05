import { calculateStrategyPayouts, SCANNER_MAX_AGE_SECONDS, type BasketSaleQuote } from "@paritypilot/domain";
import { quoteBasketSale, type CatalogReadRow } from "@paritypilot/protocol";
import type { PortfolioLedger } from "../portfolio/service.js";

/** The latest priced snapshot of a market, or null when it has none. */
export type SaleSnapshot = (groupAddress: string) => CatalogReadRow | null;

/**
 * Prices the sale of everything a basket still holds, from the same snapshot the board is priced from.
 * Only shares at the front of the wallet's first-in-first-out queue are counted, because those are the ones a
 * sale for this basket can actually sell. Returns null when the market is not trading or has no current prices.
 */
export async function basketSaleQuote(input: {
  ledger: PortfolioLedger; wallet: string; basketId: string; strategy: "yes" | "no"; browserScope?: string;
  legs: readonly { market: string; mint: string }[]; snapshot: CatalogReadRow | null; nowUnix: number;
}): Promise<BasketSaleQuote | null> {
  const row = input.snapshot, { nowUnix } = input;
  if (!row || row.markets.length !== input.legs.length || row.markets.some(market => !market)) return null;
  if (row.group.resolved || row.group.endUnix <= nowUnix || nowUnix - row.group.observedAtUnix > SCANNER_MAX_AGE_SECONDS) return null;
  if (row.group.legs.some((leg, index) => leg.address !== input.legs[index]!.market)) return null;
  const quantities: bigint[] = [];
  let cost: bigint | null = 0n;
  for (const leg of input.legs) {
    const projection = await input.ledger.read(input.wallet, leg.market, input.browserScope);
    if (projection.issues.length > 0) return null;
    let quantity = 0n;
    for (const lot of projection.lots.filter(lot => lot.mint === leg.mint)) {
      if (lot.basketId !== input.basketId) break;
      quantity += lot.quantity.amount;
      cost = lot.remainingCost === null || cost === null ? null : cost + lot.remainingCost.amount;
    }
    quantities.push(quantity);
  }
  if (quantities.every(quantity => quantity === 0n)) return null;
  let legs;
  try { legs = quoteBasketSale(row.markets as Parameters<typeof quoteBasketSale>[0], input.strategy, quantities, row.group.observedAtUnix); } catch { return null; }
  const held = calculateStrategyPayouts(input.legs.map((leg, index) => ({
    market: leg.market, yesTokens: input.strategy === "yes" ? quantities[index]! : null, noTokens: input.strategy === "no" ? quantities[index]! : null,
  })), input.strategy);
  return {
    observedAtUnix: row.group.observedAtUnix, validUntilUnix: Math.min(row.group.observedAtUnix + SCANNER_MAX_AGE_SECONDS, row.group.endUnix - 1),
    legs: legs.map(leg => ({ leg: leg.leg, quantityMicro: leg.quantity.toString(), expectedMicro: leg.expected.toString(), minimumMicro: leg.minimum.toString() })),
    expectedMicro: legs.reduce((sum, leg) => sum + leg.expected, 0n).toString(), minimumMicro: legs.reduce((sum, leg) => sum + leg.minimum, 0n).toString(),
    costMicro: cost?.toString() ?? null, holdMinimumMicro: held.lowestPayoutMicro?.toString() ?? null, endUnix: row.group.endUnix,
  };
}
