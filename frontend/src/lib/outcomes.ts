import { outcomeCountWord } from "@paritypilot/domain";

/** The colour of an outcome, by its position in the market. Eight are defined, one per supported outcome. */
export const outcomeColor = (index: number) => `var(--o${(index % 8) + 1})`;

/** "two", "three" … */
export const countWord = outcomeCountWord;

/** "it", "both", "all three" … for "sell both", "buy all four". */
export function allOf(count: number): string {
  return count <= 1 ? "it" : count === 2 ? "both" : `all ${outcomeCountWord(count)}`;
}

/** "The buy is", "Both buys are", "All four buys are". */
export function allBuysAre(count: number): string {
  return count <= 1 ? "The buy is" : count === 2 ? "Both buys are" : `All ${outcomeCountWord(count)} buys are`;
}

/** "the buy", "the two buys", "the five buys". */
export function theBuys(count: number): string {
  return count <= 1 ? "the buy" : `the ${outcomeCountWord(count)} buys`;
}
