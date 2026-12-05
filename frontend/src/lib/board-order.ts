import { profitRate, signedDriftPpm, type ProfitRate, type ScannerRow } from "@paritypilot/domain";

type Rankable = Pick<ScannerRow, "groupAddress" | "protectedSurplusMicro">;

function surplus(row: Pick<Rankable, "protectedSurplusMicro">): bigint | null {
  return row.protectedSurplusMicro !== null && /^-?\d+$/.test(row.protectedSurplusMicro) ? BigInt(row.protectedSurplusMicro) : null;
}

/** Protected surplus descending, unknown values last; ties keep their incoming order. */
export function compareProtectedSurplus(left: Rankable, right: Rankable): number {
  const a = surplus(left), b = surplus(right);
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a === b ? 0 : a > b ? -1 : 1;
}

/**
 * Display order for the market board. Rows on the backend's protected ranking come first in that order;
 * every other row follows by protected surplus (descending, nulls last). Computed on every render so the
 * first paint and every refresh use the same rule, and rows never jump after the first poll.
 */
export function orderByProtectedRanking<T extends Rankable>(rows: readonly T[], ranking: readonly Rankable[] = []): T[] {
  const rank = new Map<string, number>();
  ranking.forEach((row, index) => { if (!rank.has(row.groupAddress)) rank.set(row.groupAddress, index); });
  return rows
    .map((row, index) => ({ row, index }))
    .sort((left, right) => {
      const a = rank.get(left.row.groupAddress), b = rank.get(right.row.groupAddress);
      if (a !== undefined || b !== undefined) {
        if (a === undefined) return 1;
        if (b === undefined) return -1;
        return a - b;
      }
      return compareProtectedSurplus(left.row, right.row) || left.index - right.index;
    })
    .map(({ row }) => row);
}

/** Highest-ranked open market with a positive protected surplus, if any. */
export function topRankedMarket<T extends Rankable & Pick<ScannerRow, "lifecycle">>(rows: readonly T[], ranking: readonly T[] = []): T | null {
  const ordered = ranking.length ? [...ranking] : orderByProtectedRanking(rows);
  return ordered.find(row => row.lifecycle === "active" && (surplus(row) ?? 0n) > 0n) ?? null;
}

/** The open market whose YES prices sit furthest from 100%, with a live price for every outcome. */
export function widestGap<T extends Pick<ScannerRow, "lifecycle" | "yesPrices">>(rows: readonly T[]): T | null {
  let best: T | null = null, bestGap = -1;
  for (const row of rows) {
    const prices = row.yesPrices;
    if (row.lifecycle !== "active" || !prices || prices.some(price => !Number.isFinite(price))) continue;
    const gap = Math.abs(signedDriftPpm(prices));
    if (gap > bestGap) { best = row; bestGap = gap; }
  }
  return best;
}

type Timed = Pick<ScannerRow, "protectedSurplusMicro" | "spendMicro" | "endUnix">;

/** A row's minimum profit per day until trading closes, or null when it has no priced basket. */
export function rowProfitRate(row: Timed, nowUnix: number): ProfitRate | null {
  const profit = surplus(row);
  if (profit === null || !row.spendMicro || !/^\d+$/.test(row.spendMicro)) return null;
  return profitRate(profit, BigInt(row.spendMicro), row.endUnix, nowUnix);
}

/** Highest minimum profit per day first; rows without a rate keep their order after the rest. */
export function orderByProfitPerDay<T extends Timed>(rows: readonly T[], nowUnix: number): T[] {
  return rows
    .map((row, index) => ({ row, index, rate: rowProfitRate(row, nowUnix)?.perDayMicro ?? null }))
    .sort((left, right) => left.rate === null || right.rate === null
      ? (left.rate === null ? 1 : 0) - (right.rate === null ? 1 : 0) || left.index - right.index
      : left.rate === right.rate ? left.index - right.index : left.rate > right.rate ? -1 : 1)
    .map(({ row }) => row);
}
