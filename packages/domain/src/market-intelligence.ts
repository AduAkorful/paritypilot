import { supportedOutcomeCount } from "./outcomes.js";
import type { SourceClassification } from "./types.js";
import type { ApprovalStatus } from "./catalog.js";
type HistoricalQuote = { budgetMicro: string; spendMicro?: string | null; protectedSurplusMicro: string | null; optimisticSurplusMicro: string | null; eligible: boolean; reason: string | null };
/**
 * Prices are recorded once per minute. Every page reads readings a minute or more apart, and four a minute filled
 * the hosted database about four times as fast. Rows written before this change are 15 seconds apart.
 */
export const RECORDED_SPACING_SECONDS = 60;
export type MarketHistoryPoint = {
  groupAddress: string; outcomeLabels: string[]; legAddresses: string[]; observedAtUnix: number; slot: string; fingerprint: string;
  source: SourceClassification; approvalStatus: ApprovalStatus; reviewed: boolean; reasons: string[];
  yesPrices: number[] | null;
  quote: HistoricalQuote | null;
  presetQuotes?: HistoricalQuote[];
  yesQuotes?: HistoricalQuote[];
};
export function validateHistoryPoint(p: MarketHistoryPoint): void {
  if (!p.groupAddress || !Number.isSafeInteger(p.observedAtUnix) || p.observedAtUnix < 0 || !/^\d+$/.test(p.slot) || !p.fingerprint || !["controlled_demo", "reviewed_external"].includes(p.source) || !["candidate", "approved", "suspended"].includes(p.approvalStatus) || typeof p.reviewed !== "boolean" || !Array.isArray(p.reasons) || p.reasons.some(r => typeof r !== "string")) throw new Error("Invalid history identity");
  if (!Array.isArray(p.outcomeLabels) || !supportedOutcomeCount(p.outcomeLabels.length) || p.outcomeLabels.some(l=>typeof l!=="string") || !Array.isArray(p.legAddresses) || p.legAddresses.length !== p.outcomeLabels.length || new Set(p.legAddresses).size !== p.legAddresses.length || p.legAddresses.some(a=>typeof a!=="string"||!a)) throw new Error("Invalid history outcomes");
  if (p.yesPrices !== null && (!Array.isArray(p.yesPrices) || p.yesPrices.length !== p.outcomeLabels.length || p.yesPrices.some(n => !Number.isFinite(n) || n < 0 || n > 1))) throw new Error("Invalid historical price");
  const quotes = [...(p.quote ? [p.quote] : []), ...(p.presetQuotes ?? [])];
  const yesQuotes = p.yesQuotes ?? [];
  if ([quotes, yesQuotes].some(set => new Set(set.map(q => q.budgetMicro)).size !== set.length) ||
      [...quotes, ...yesQuotes].some(q => !/^\d+$/.test(q.budgetMicro) || BigInt(q.budgetMicro) <= 0n ||
      [q.protectedSurplusMicro, q.optimisticSurplusMicro].some(n => n !== null && !/^-?\d+$/.test(n)) ||
      (q.spendMicro != null && !/^[1-9]\d*$/.test(q.spendMicro)) || typeof q.eligible !== "boolean")) throw new Error("Invalid historical quote");
}
export function priceDirection(prices: readonly number[] | null): "overround" | "underround" | "balanced" | "unavailable" {
  if (!prices || !supportedOutcomeCount(prices.length) || prices.some(n => !Number.isFinite(n) || n < 0 || n > 1)) return "unavailable";
  // Classification is descriptive; money and entry eligibility never use these rounded display prices.
  const ppm = prices.reduce((s, n) => s + Math.round(n * 1_000_000), 0);
  return ppm > 1_000_000 ? "overround" : ppm < 1_000_000 ? "underround" : "balanced";
}
/**
 * `spacingSeconds` is how far apart the readings were taken (60 as recorded, more when a sample is read). A hole in
 * the record is three missed readings, and only neighbouring readings are compared.
 */
export function summarizeMarketHistory(points: readonly MarketHistoryPoint[], spacingSeconds = RECORDED_SPACING_SECONDS) {
  const hole = 3 * spacingSeconds;
  let previous: MarketHistoryPoint | undefined;
  const directions = { overround: 0, underround: 0, balanced: 0, unavailable: 0 };
  const changes: Array<{ atUnix: number; slot: string; fields: string[]; previousFingerprint: string; fingerprint: string; before: { source: string; approvalStatus: string; reviewed: boolean; reasons: string[]; quoteReason: string | null }; after: { source: string; approvalStatus: string; reviewed: boolean; reasons: string[]; quoteReason: string | null } }> = [];
  const gaps: Array<{ fromUnix: number; toUnix: number; seconds: number }> = [];
  const budgets = new Map<string, { strategy: "no" | "yes"; budgetMicro: string; quotedSamples: number; positiveProtectedSamples: number; quoteEligibleSamples: number; positiveWindows: number; sampledPositiveSeconds: number; bestProtectedMicro: string | null; worstProtectedMicro: string | null }>();
  let minDrift: number | null = null, maxDrift: number | null = null;
  let pricedSamples = 0, absoluteDriftTotalPpm = 0, maxAbsoluteDriftPpm: number | null = null, withinOnePercent = 0, withinFivePercent = 0;
  let comparablePairs = 0, tightened = 0, widened = 0, unchanged = 0, excludedPairs = 0;
  const absoluteDriftPpm = (prices: readonly number[]) => Math.abs(prices.reduce((sum, price) => sum + Math.round(price * 1_000_000), 0) - 1_000_000);
  for (const p of points) {
    validateHistoryPoint(p);
    if (previous && (previous.groupAddress !== p.groupAddress || p.observedAtUnix <= previous.observedAtUnix)) throw new Error("History must be strictly ordered for one group");
    directions[priceDirection(p.yesPrices)]++;
    if (p.yesPrices) {
      const drift = p.yesPrices.reduce((s, n) => s + n, 0) - 1; minDrift = minDrift === null ? drift : Math.min(minDrift, drift); maxDrift = maxDrift === null ? drift : Math.max(maxDrift, drift);
      const absolute = absoluteDriftPpm(p.yesPrices); pricedSamples++; absoluteDriftTotalPpm += absolute; maxAbsoluteDriftPpm = Math.max(maxAbsoluteDriftPpm ?? 0, absolute);
      if (absolute <= 10_000) withinOnePercent++; if (absolute <= 50_000) withinFivePercent++;
    }
    if (previous) {
      const seconds = p.observedAtUnix - previous.observedAtUnix;
      if (seconds > hole) gaps.push({ fromUnix: previous.observedAtUnix, toUnix: p.observedAtUnix, seconds });
      const comparable = seconds <= hole && previous.yesPrices && p.yesPrices && previous.fingerprint === p.fingerprint && JSON.stringify(previous.outcomeLabels) === JSON.stringify(p.outcomeLabels) && JSON.stringify(previous.legAddresses) === JSON.stringify(p.legAddresses);
      if (comparable && previous.yesPrices && p.yesPrices) {
        comparablePairs++; const before = absoluteDriftPpm(previous.yesPrices), after = absoluteDriftPpm(p.yesPrices);
        if (after < before) tightened++; else if (after > before) widened++; else unchanged++;
      } else excludedPairs++;
      const fields: string[] = [];
      if (previous.fingerprint !== p.fingerprint) fields.push("identity_or_resolution");
      if (JSON.stringify(previous.outcomeLabels)!==JSON.stringify(p.outcomeLabels) || JSON.stringify(previous.legAddresses)!==JSON.stringify(p.legAddresses)) fields.push("outcome_definitions");
      if (previous.source !== p.source) fields.push("source");
      if (previous.approvalStatus !== p.approvalStatus || previous.reviewed !== p.reviewed) fields.push("review");
      if ([...previous.reasons].sort().join("|") !== [...p.reasons].sort().join("|")) fields.push("eligibility_reasons");
      if (previous.quote?.reason !== p.quote?.reason) fields.push("quote_status");
      if (fields.length) changes.push({ atUnix: p.observedAtUnix, slot: p.slot, fields, previousFingerprint: previous.fingerprint, fingerprint: p.fingerprint, before: { source: previous.source, approvalStatus: previous.approvalStatus, reviewed: previous.reviewed, reasons: [...previous.reasons], quoteReason: previous.quote?.reason ?? null }, after: { source: p.source, approvalStatus: p.approvalStatus, reviewed: p.reviewed, reasons: [...p.reasons], quoteReason: p.quote?.reason ?? null } });
    }
    const strategies = [
      { strategy: "no", current: [...(p.quote ? [p.quote] : []), ...(p.presetQuotes ?? [])], prior: [previous?.quote, ...(previous?.presetQuotes ?? [])] },
      { strategy: "yes", current: p.yesQuotes ?? [], prior: previous?.yesQuotes ?? [] },
    ] as const;
    for (const { strategy, current, prior } of strategies) for (const q of current) {
      const key = `${strategy}:${q.budgetMicro}`;
      const b = budgets.get(key) ?? { strategy, budgetMicro: q.budgetMicro, quotedSamples: 0, positiveProtectedSamples: 0, quoteEligibleSamples: 0,
        positiveWindows: 0, sampledPositiveSeconds: 0, bestProtectedMicro: null, worstProtectedMicro: null };
      if (q.eligible && q.protectedSurplusMicro !== null && BigInt(q.protectedSurplusMicro) > 0n) {
        const priorQuote = prior.find(item => item?.budgetMicro === q.budgetMicro);
        const interval = previous ? p.observedAtUnix - previous.observedAtUnix : Infinity;
        if (previous && priorQuote?.eligible && priorQuote.protectedSurplusMicro && BigInt(priorQuote.protectedSurplusMicro) > 0n &&
            previous.fingerprint === p.fingerprint && previous.source === p.source && previous.approvalStatus === p.approvalStatus && previous.reviewed === p.reviewed &&
            previous.outcomeLabels.every((label, index) => label === p.outcomeLabels[index]) &&
            Math.floor(p.observedAtUnix / spacingSeconds) - Math.floor(previous.observedAtUnix / spacingSeconds) === 1) b.sampledPositiveSeconds += interval;
        else b.positiveWindows++;
      }
      if (q.protectedSurplusMicro !== null) b.quotedSamples++;
      if (q.eligible) b.quoteEligibleSamples++;
      if (q.protectedSurplusMicro !== null) {
        const amount = BigInt(q.protectedSurplusMicro); if (amount > 0n) b.positiveProtectedSamples++;
        if (b.bestProtectedMicro === null || amount > BigInt(b.bestProtectedMicro)) b.bestProtectedMicro = amount.toString();
        if (b.worstProtectedMicro === null || amount < BigInt(b.worstProtectedMicro)) b.worstProtectedMicro = amount.toString();
      }
      budgets.set(key, b);
    }
    previous = p;
  }
  return { quality: { pricedSamples, withinOnePercent, withinFivePercent, meanAbsoluteDriftPpm: pricedSamples ? Math.round(absoluteDriftTotalPpm / pricedSamples) : null, maxAbsoluteDriftPpm, comparablePairs, tightened, widened, unchanged, excludedPairs, sampleWeighted: true as const }, samples: points.length, firstObservedUnix: points[0]?.observedAtUnix ?? null, lastObservedUnix: points.at(-1)?.observedAtUnix ?? null, directions, minDrift, maxDrift, budgets: [...budgets.values()].filter(budget => budget.strategy === "no").map(({ strategy: _strategy, ...budget }) => budget), strategyBudgets: [...budgets.values()], gapCount: gaps.length, gaps: gaps.slice(-50), changeCount: changes.length, changes: changes.slice(-100), executionEnabled: false as const, interpretation: "observed_estimates_only" as const };
}
/** Sample actual observations and mark all underlying gaps/identity changes, even when decimated. */
export function sampleHistory(points: readonly MarketHistoryPoint[], maximum: number, spacingSeconds = RECORDED_SPACING_SECONDS) {
  if (!Number.isSafeInteger(maximum) || maximum < 2 || maximum > 720) throw new Error("History sample limit must be 2–720");
  const indices = points.length <= maximum ? points.map((_,i)=>i) : [...new Set(Array.from({length:maximum},(_,i)=>Math.floor(i*(points.length-1)/(maximum-1))))];
  let previous = -1;
  return indices.map(index => {
    let breakBefore = previous < 0;
    for(let i=Math.max(1,previous+1);i<=index;i++) if(points[i]!.observedAtUnix-points[i-1]!.observedAtUnix>3*spacingSeconds || points[i]!.fingerprint!==points[i-1]!.fingerprint || JSON.stringify(points[i]!.outcomeLabels)!==JSON.stringify(points[i-1]!.outcomeLabels) || JSON.stringify(points[i]!.legAddresses)!==JSON.stringify(points[i-1]!.legAddresses) || !points[i]!.yesPrices || !points[i-1]!.yesPrices) breakBefore=true;
    previous=index;return {...points[index]!,breakBefore};
  });
}
export function parseCollateralFilter(value: string): bigint | null {
  if (value === "") return 0n;
  if (!/^\d{1,12}(\.\d{1,6})?$/.test(value)) return null;
  const [whole, fraction = ""] = value.split("."); return BigInt(whole!) * 1_000_000n + BigInt(fraction.padEnd(6, "0"));
}
export type SearchableMarket = { groupAddress: string; name: string; authority: string; outcomeLabels: string[]; source: string; approvalStatus: string; endUnix: number; yesPrices: readonly number[] | null; protectedSurplusMicro: string | null; reasons: string[] };
export type MarketFilters = { search: string; source: "all" | "controlled_demo" | "reviewed_external"; direction: "all" | "overround" | "underround" | "balanced"; lifecycle: "all" | "open" | "ended"; expiresWithinSeconds: number | null; minimumProtected: string; blockedOnly: boolean };
export const EMPTY_MARKET_FILTERS: MarketFilters = { search: "", source: "all", direction: "all", lifecycle: "all", expiresWithinSeconds: null, minimumProtected: "", blockedOnly: false };
/** Filters preserve input order; they cannot turn monitoring rows into executable opportunities. */
export function filterMarkets<T extends SearchableMarket>(markets: readonly T[], filters: MarketFilters, now: number): T[] {
  const minimum = parseCollateralFilter(filters.minimumProtected), query = filters.search.trim().toLocaleLowerCase();
  if (minimum === null || !Number.isSafeInteger(now)) return [];
  return markets.filter(m => (!query || [m.groupAddress,m.name,m.authority,...m.outcomeLabels].some(s=>s.toLocaleLowerCase().includes(query))) && (filters.source === "all" || m.source === filters.source) && (filters.direction === "all" || priceDirection(m.yesPrices) === filters.direction) && (filters.lifecycle === "all" || (filters.lifecycle === "ended" ? m.endUnix <= now : m.endUnix > now)) && (filters.expiresWithinSeconds === null || (m.endUnix > now && m.endUnix - now <= filters.expiresWithinSeconds)) && (!filters.blockedOnly || m.reasons.length > 0 || m.approvalStatus !== "approved") && (filters.minimumProtected === "" || (m.protectedSurplusMicro !== null && /^-?\d+$/.test(m.protectedSurplusMicro) && BigInt(m.protectedSurplusMicro) >= minimum)));
}
