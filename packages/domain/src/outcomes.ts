/**
 * How many outcomes a market may have. One outcome wins; a group with fewer than two is not a market,
 * and beyond eight the screens and the number of transactions both stop being usable.
 */
export const MIN_OUTCOMES = 2;
export const MAX_OUTCOMES = 8;

/** Position of an outcome within its group, from zero. */
export type LegIndex = number;

export function supportedOutcomeCount(count: number): boolean {
  return Number.isInteger(count) && count >= MIN_OUTCOMES && count <= MAX_OUTCOMES;
}

export function validLegIndex(leg: unknown, count: number): leg is LegIndex {
  return typeof leg === "number" && Number.isInteger(leg) && leg >= 0 && leg < count;
}

export const legIndexes = (count: number): LegIndex[] => Array.from({ length: count }, (_, leg) => leg);

/** "two", "three" … for copy that names the number of outcomes. */
export function outcomeCountWord(count: number): string {
  return ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight"][count] ?? String(count);
}
