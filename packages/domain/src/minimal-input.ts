import type { LegQuote, LegQuoteResult } from "./surplus.js";

/**
 * Finds the smallest spend on one outcome whose minimum fill reaches a target quantity.
 *
 * A basket is sized by asking this for many quantities, and a larger quantity never needs a smaller spend. Each
 * answer therefore narrows the range the next search has to cover, which matters most on markets with many outcomes.
 * The answers are the same as searching the whole range each time.
 */
export function minimalInputFinder(
  quote: (leg: number, input: bigint) => LegQuoteResult,
  valid: (quote: LegQuote, input: bigint) => boolean,
): (leg: number, target: bigint, ceiling: bigint) => LegQuote | "quote_failed" | null {
  const solved = new Map<number, { target: bigint; quote: LegQuote }[]>();
  return (leg, target, ceiling) => {
    const known = solved.get(leg) ?? [];
    let lo = 1n, hi = ceiling, best: LegQuote | null = null;
    for (const entry of known) {
      if (entry.target === target) return entry.quote.input <= ceiling ? entry.quote : null;
      if (entry.target < target) { if (entry.quote.input > lo) lo = entry.quote.input; }
      else if (entry.quote.input <= ceiling && (!best || entry.quote.input < best.input)) { best = entry.quote; hi = entry.quote.input - 1n; }
    }
    while (lo <= hi) {
      const mid = (lo + hi) / 2n, result = quote(leg, mid);
      if (!result.ok || !valid(result.quote, mid)) return "quote_failed";
      if (result.quote.minimumOutput >= target) { best = result.quote; hi = mid - 1n; } else lo = mid + 1n;
    }
    if (best) { known.push({ target, quote: best }); solved.set(leg, known); }
    return best;
  };
}
