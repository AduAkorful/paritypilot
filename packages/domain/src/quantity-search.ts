/** Feasible ranges up to this size are scored at every integer quantity. */
export const EXHAUSTIVE_QUANTITY_LIMIT = 64n;
const GRID_POINTS = 33;
const REFINE_STEPS = 48;
/** Once refinement narrows to this many quantities, score them all. */
const FINAL_SCAN = 16n;

export type ScoredQuantity<T> = { quantity: bigint; surplus: bigint; value: T };
export type QuantityScore<T> = { surplus: bigint; value: T } | null | "quote_failed";

export type QuantitySearch<T> = {
  best: ScoredQuantity<T> | null;
  exhaustive: boolean;
  evaluations: number;
};

/**
 * Find the equal quantity with the highest protected surplus in [1, feasibleMax].
 *
 * Price impact makes surplus rise then fall with size, and integer rounding adds small
 * steps. A coarse grid locates the best region, even when the profitable band is narrower
 * than the grid spacing, because the best grid point sits next to the peak. Ternary
 * narrowing then refines inside the neighbouring grid cells. The best point ever scored is
 * returned, so a non-concave curve can only cost precision, never return a worse grid point.
 *
 * `prefer` breaks exact surplus ties; by default the larger quantity wins.
 */
export function searchBestQuantity<T>(
  feasibleMax: bigint,
  score: (quantity: bigint) => QuantityScore<T>,
  prefer: (a: ScoredQuantity<T>, b: ScoredQuantity<T>) => boolean = (a, b) => a.quantity > b.quantity,
): QuantitySearch<T> | "quote_failed" {
  const seen = new Map<bigint, ScoredQuantity<T> | null>();
  let best: ScoredQuantity<T> | null = null;
  let failed = false;

  const at = (quantity: bigint): ScoredQuantity<T> | null => {
    if (seen.has(quantity)) return seen.get(quantity)!;
    const result = score(quantity);
    if (result === "quote_failed") { failed = true; return null; }
    const scored = result && { quantity, surplus: result.surplus, value: result.value };
    seen.set(quantity, scored);
    if (scored && (!best || scored.surplus > best.surplus || (scored.surplus === best.surplus && prefer(scored, best)))) best = scored;
    return scored;
  };
  const surplusAt = (quantity: bigint) => at(quantity)?.surplus ?? null;

  if (feasibleMax <= 0n) return { best: null, exhaustive: true, evaluations: 0 };
  if (feasibleMax <= EXHAUSTIVE_QUANTITY_LIMIT) {
    for (let quantity = 1n; quantity <= feasibleMax && !failed; quantity++) at(quantity);
    return failed ? "quote_failed" : { best, exhaustive: true, evaluations: seen.size };
  }

  const grid: bigint[] = [];
  for (let i = 0; i < GRID_POINTS; i++) grid.push(1n + (feasibleMax - 1n) * BigInt(i) / BigInt(GRID_POINTS - 1));
  let peak = 0;
  for (let i = 0; i < grid.length && !failed; i++) {
    const surplus = surplusAt(grid[i]!);
    const leader = surplusAt(grid[peak]!);
    if (surplus !== null && (leader === null || surplus > leader)) peak = i;
  }
  if (failed) return "quote_failed";

  let lo = grid[Math.max(0, peak - 1)]!;
  let hi = grid[Math.min(grid.length - 1, peak + 1)]!;
  for (let step = 0; step < REFINE_STEPS && hi - lo > FINAL_SCAN && !failed; step++) {
    const third = (hi - lo) / 3n;
    const left = lo + third, right = hi - third;
    const leftSurplus = surplusAt(left), rightSurplus = surplusAt(right);
    if (leftSurplus === null && rightSurplus === null) break;
    // Keep the side that holds the better point; on a tie keep the middle third's neighbourhood.
    if (rightSurplus === null || (leftSurplus !== null && leftSurplus > rightSurplus)) hi = right;
    else if (leftSurplus === null || rightSurplus > leftSurplus) lo = left;
    else { lo = left; hi = right; }
  }
  for (let quantity = lo; quantity <= hi && hi - lo <= FINAL_SCAN && !failed; quantity++) at(quantity);
  return failed ? "quote_failed" : { best, exhaustive: false, evaluations: seen.size };
}
