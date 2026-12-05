import { summarizeMarketHistory, type MarketHistoryPoint } from "./market-intelligence.js";
import type { SourceClassification } from "./types.js";

/** Aggregate figures for one market over one window. Shares are 0–1; drift is in parts per million of 100%. */
export type ParityWindow = {
  samples: number;
  pricedSamples: number;
  meanAbsoluteDriftPpm: number | null;
  maxAbsoluteDriftPpm: number | null;
  withinOnePercentShare: number | null;
  overroundShare: number | null;
  underroundShare: number | null;
  /** Share of quoted samples where a YES or NO basket at the reference budget had a positive protected surplus. */
  positiveBasketShare: number | null;
  quotedSamples: number;
  firstObservedUnix: number | null;
  lastObservedUnix: number | null;
  truncated: boolean;
};

export type ParityMarket = {
  groupAddress: string;
  name: string;
  source: SourceClassification;
  /** Who approved the listing; absent on reports written before automatic checks existed. */
  reviewedBy?: "operator" | "automatic";
  outcomeLabels: string[];
  endUnix: number;
  open: boolean;
  current: { observedAtUnix: number; driftPpm: number } | null;
  windows: { "24h": ParityWindow; "7d": ParityWindow };
  spark: Array<{ atUnix: number; driftPpm: number | null }>;
  /** The recorded gap just before the first buy made through the app and just after the latest one. */
  basketEffect?: BasketEffect | null;
};

/**
 * What the gap was on either side of the buys made through the app. Other traders move the same
 * prices, so this is an observation of before and after, not a measure of cause.
 */
export type BasketEffect = {
  buys: number;
  before: { observedAtUnix: number; driftPpm: number };
  after: { observedAtUnix: number; driftPpm: number };
};

/** The headline across every market with a before and an after: average distance from 100% on each side. */
export function summarizeBasketEffects(markets: readonly Pick<ParityMarket, "basketEffect">[]): { markets: number; buys: number; beforePpm: number; afterPpm: number } | null {
  const effects = markets.flatMap(market => market.basketEffect ? [market.basketEffect] : []);
  if (effects.length === 0) return null;
  const mean = (values: number[]) => Math.round(values.reduce((sum, value) => sum + value, 0) / values.length);
  return {
    markets: effects.length, buys: effects.reduce((sum, effect) => sum + effect.buys, 0),
    beforePpm: mean(effects.map(effect => Math.abs(effect.before.driftPpm))), afterPpm: mean(effects.map(effect => Math.abs(effect.after.driftPpm))),
  };
}

export type ParityReport = {
  asOfUnix: number;
  budgetMicro: string;
  coverage: "collected_observations_only";
  markets: ParityMarket[];
};

export type PublicStats = {
  asOfUnix: number;
  basis: "finalized_receipts";
  completedBaskets: number;
  swapTransactions: number;
  tradedMicro: string;
  claimsSettled: number;
  protocolFeesMicro: string | null;
  walletAddresses: number;
  excludedTestWallets: number;
  latestBaskets: Array<{ groupAddress: string; name: string | null; strategy: "yes" | "no"; signatures: string[] }>;
  truncated: boolean;
};

const ONE_PPM = 1_000_000;

/** Signed distance of the YES prices' sum from 100%, rounded per leg to whole ppm so equal inputs give equal outputs. */
export function signedDriftPpm(prices: readonly number[]): number {
  return prices.reduce((sum, price) => sum + Math.round(price * ONE_PPM), 0) - ONE_PPM;
}

function positiveAt(point: MarketHistoryPoint, budgetMicro: string): boolean | null {
  const quotes = [...(point.quote ? [point.quote] : []), ...(point.presetQuotes ?? []), ...(point.yesQuotes ?? [])]
    .filter(quote => quote.budgetMicro === budgetMicro && quote.protectedSurplusMicro !== null);
  if (quotes.length === 0) return null;
  return quotes.some(quote => quote.eligible && BigInt(quote.protectedSurplusMicro!) > 0n);
}

/** `points` must belong to one market and be strictly ascending in time. */
export function summarizeParityWindow(points: readonly MarketHistoryPoint[], budgetMicro: string, truncated = false): ParityWindow {
  const summary = summarizeMarketHistory(points);
  const { pricedSamples } = summary.quality;
  let quotedSamples = 0, positiveSamples = 0;
  for (const point of points) {
    const positive = positiveAt(point, budgetMicro);
    if (positive === null) continue;
    quotedSamples++;
    if (positive) positiveSamples++;
  }
  const share = (count: number, total: number) => total ? count / total : null;
  return {
    samples: summary.samples,
    pricedSamples,
    meanAbsoluteDriftPpm: summary.quality.meanAbsoluteDriftPpm,
    maxAbsoluteDriftPpm: summary.quality.maxAbsoluteDriftPpm,
    withinOnePercentShare: share(summary.quality.withinOnePercent, pricedSamples),
    overroundShare: share(summary.directions.overround, pricedSamples),
    underroundShare: share(summary.directions.underround, pricedSamples),
    positiveBasketShare: share(positiveSamples, quotedSamples),
    quotedSamples,
    firstObservedUnix: summary.firstObservedUnix,
    lastObservedUnix: summary.lastObservedUnix,
    truncated,
  };
}

/**
 * Fixed time buckets ending at `nowUnix`. Each bucket shows the last observed drift inside it, or null when
 * nothing was priced there, so collection gaps stay visible instead of being drawn as flat lines.
 */
export function paritySpark(points: readonly MarketHistoryPoint[], nowUnix: number, windowSeconds = 86_400, buckets = 96) {
  if (!Number.isSafeInteger(buckets) || buckets < 2 || buckets > 720 || windowSeconds <= 0) throw new Error("Invalid spark shape");
  const width = windowSeconds / buckets;
  const start = nowUnix - windowSeconds;
  const series: Array<{ atUnix: number; driftPpm: number | null }> = Array.from({ length: buckets }, (_, index) =>
    ({ atUnix: Math.round(start + width * (index + 1)), driftPpm: null }));
  for (const point of points) {
    if (!point.yesPrices || point.observedAtUnix <= start || point.observedAtUnix > nowUnix) continue;
    const index = Math.min(buckets - 1, Math.floor((point.observedAtUnix - start) / width));
    series[index]!.driftPpm = signedDriftPpm(point.yesPrices);
  }
  return series;
}

/** Open markets first, widest live gap first; closed markets after, by their 24h average gap. */
export function rankParity(markets: readonly ParityMarket[]): ParityMarket[] {
  const live = (market: ParityMarket) => market.current ? Math.abs(market.current.driftPpm) : -1;
  const average = (market: ParityMarket) => market.windows["24h"].meanAbsoluteDriftPpm ?? -1;
  return [...markets].sort((left, right) =>
    Number(right.open) - Number(left.open) || live(right) - live(left) || average(right) - average(left) ||
    left.groupAddress.localeCompare(right.groupAddress));
}
