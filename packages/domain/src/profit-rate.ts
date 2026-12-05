const DAY_SECONDS = 86_400;
const YEAR_DAYS = 365n;

export type ProfitRate = {
  /** Whole days the money is tied up, rounded up, never less than one. */
  days: number;
  perDayMicro: bigint;
  /** Profit over the amount paid, scaled to a year, in hundredths of a percent. Simple, not compounded. */
  annualisedBps: bigint;
};

/**
 * How fast a profit is earned: profit divided by the days until trading closes. A market settles no earlier than
 * that, and may settle later, so this is the best case for timing. Anything closing within a day counts as one
 * day, so a short market never shows a daily figure larger than the profit itself.
 */
export function profitRate(profitMicro: bigint, paidMicro: bigint, endUnix: number, nowUnix: number): ProfitRate | null {
  if (paidMicro <= 0n || !Number.isSafeInteger(endUnix) || !Number.isSafeInteger(nowUnix) || endUnix <= nowUnix) return null;
  const days = Math.max(1, Math.ceil((endUnix - nowUnix) / DAY_SECONDS));
  const span = BigInt(days);
  return { days, perDayMicro: profitMicro / span, annualisedBps: (profitMicro * 10_000n * YEAR_DAYS) / (paidMicro * span) };
}
