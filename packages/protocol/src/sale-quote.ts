import type { MarketAccount } from "@pm-amm/sdk";
import { minOutput, quoteSwap } from "./pm-amm-helpers.js";

export type SaleLegQuote = { leg: number; quantity: bigint; expected: bigint; minimum: bigint };

/**
 * What selling outcome shares back to each leg's pool returns, after the fee and the price the sale itself moves.
 * Each leg has its own pool, so the legs do not affect each other and their proceeds can be added.
 * A leg with nothing to sell is left out. This is a quote from pool state, not a simulation.
 */
export function quoteBasketSale(markets: readonly MarketAccount[], strategy: "yes" | "no", quantities: readonly bigint[], nowUnix: number): SaleLegQuote[] {
  if (markets.length !== quantities.length) throw new Error("One quantity per market is required");
  return quantities.flatMap((quantity, leg) => {
    if (quantity <= 0n) return [];
    if (quantity > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("Sale quantity is too large");
    const quote = quoteSwap(markets[leg]!, strategy === "yes" ? "yesToUsdc" : "noToUsdc", Number(quantity), nowUnix);
    return [{ leg, quantity, expected: BigInt(quote.out), minimum: BigInt(minOutput(quote)) }];
  });
}
