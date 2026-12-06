import type { MarketAccount } from "@pm-amm/sdk";
import { quoteSwap } from "./pm-amm-helpers.js";

/**
 * Leaving a position without the sale fee. PREDICT charges its 2% fee on swaps that touch the collateral; a swap
 * between YES and NO is free, and one YES plus one NO can be redeemed for exactly 1.00 of collateral at any time.
 * So a holder can swap part of a position to the opposite side and redeem the pairs: the same trade against the pool
 * as a sale, without the fee. This uses two public instructions of the program as documented, nothing else.
 */

/** Head room between the quoted swap output and the pairs redeemed, so a small price move does not fail the exit. */
export const PAIR_EXIT_MARGIN_BPS = 20;

export type PairExitQuote = {
  /** Tokens of the held side swapped to the opposite side. */
  swapInMicro: number;
  /** Pairs redeemed, which is also the collateral received and the least the swap must return. */
  pairsMicro: number;
  /** What selling the same quantity to the pool returns after the fee, for comparison. */
  saleOutMicro: number;
};

/**
 * Splits `quantity` of one side into a part to swap and a part to keep, so that the swap returns at least as many
 * opposite tokens as are kept. Every token of the held side is used: swapped or redeemed. Null when nothing can be redeemed.
 */
export function quotePairExit(market: MarketAccount, side: "yes" | "no", quantity: number, now: number): PairExitQuote | null {
  if (!Number.isSafeInteger(quantity) || quantity <= 1) return null;
  const direction = side === "yes" ? "yesToNo" : "noToYes";
  const covered = (swapIn: number) => Math.floor((quoteSwap(market, direction, swapIn, now).out * (10_000 - PAIR_EXIT_MARGIN_BPS)) / 10_000) >= quantity - swapIn;
  if (!covered(quantity - 1)) return null;
  let low = 1, high = quantity - 1;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (covered(middle)) high = middle; else low = middle + 1;
  }
  const pairs = quantity - low;
  if (pairs <= 0) return null;
  return { swapInMicro: low, pairsMicro: pairs, saleOutMicro: quoteSwap(market, side === "yes" ? "yesToUsdc" : "noToUsdc", quantity, now).out };
}
