import { supportedOutcomeCount } from "@paritypilot/domain";
import { DEFAULT_BUDGET_MICRO, MAX_BUDGET_MICRO, SCANNER_MAX_AGE_SECONDS, type HistoricalClosePrices, type MarketHistoryWindow, type OutcomeBoardView, type OutcomeQuoteView, type ScannerCatalog, type ScannerHistory, type ScannerMarket, type ScannerRow, type ScannerSizing, type Strategy, type ParityReport, type PublicStats } from "@paritypilot/domain";
import { backendOrigin } from "../backend-origin";
import { quoteFreshness } from "../wallet/quote-freshness";
import { performanceApi, reportPerformance } from "@/lib/performance";
import { validParityReport, validRecordedPrices } from "./validate";

type Options = { backend: string; signal?: AbortSignal };

export class ScannerRequestError extends Error {
  constructor(readonly status: number, message: string, readonly retryAfterMs = 0) { super(message); }
}

async function read(options: Options, path: string): Promise<unknown> {
  const endpoint = new URL(path, backendOrigin(options.backend));
  const started = typeof performance !== "undefined" ? performance.now() : 0;
  const response = await fetch(endpoint, { cache: "no-store", redirect: "error", signal: options.signal });
  if (started > 0) reportPerformance("API", performance.now() - started, performanceApi(endpoint.pathname));
  const body: unknown = await response.json().catch(error => {
    if (options.signal?.aborted) throw error;
    return null;
  });
  if (!response.ok) {
    const details = body && typeof body === "object" && "error" in body ? body.error : null;
    const retryAfter = Number(response.headers.get("retry-after"));
    throw new ScannerRequestError(response.status, typeof details === "string" ? details : "Market data is unavailable.",
      Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter, 300) * 1000 : 0);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new ScannerRequestError(502, "Market data response is invalid.");
  return body;
}

function marketPath(address: string) {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) throw new Error("A canonical Solana group address is required.");
  return `/catalog/${encodeURIComponent(address)}`;
}

function budgetParam(budget: bigint) {
  if (budget < 3n || budget > MAX_BUDGET_MICRO) throw new Error("The basket budget is outside the supported range.");
  return budget.toString();
}

export async function readScannerCatalog(options: Options & { budgetMicro?: bigint; strategy?: Strategy | "both" }): Promise<ScannerCatalog> {
  const budget = budgetParam(options.budgetMicro ?? DEFAULT_BUDGET_MICRO);
  const result = await read(options, `/catalog?budget=${budget}${options.strategy ? `&strategy=${options.strategy}` : ""}`) as ScannerCatalog;
  if ((options.strategy && result.requestedStrategy !== options.strategy) || result.requestedBudgetMicro !== budget || !Array.isArray(result.groups) || !Array.isArray(result.protectedRanking) ||
      !Array.isArray(result.executableRanking) || !["current", "stale", "unavailable"].includes(result.connection) ||
      !Number.isSafeInteger(result.asOfUnix) || result.groups.some(row => row.budgetMicro !== null && row.budgetMicro !== budget)) {
    throw new ScannerRequestError(502, "Catalog response did not match the requested budget.");
  }
  return result;
}

export async function readScannerMarket(options: Options & { group: string; budgetMicro?: bigint; strategy?: Strategy }): Promise<ScannerMarket> {
  const path = marketPath(options.group);
  const query = new URLSearchParams();
  if (options.budgetMicro !== undefined) query.set("budget", budgetParam(options.budgetMicro));
  if (options.strategy !== undefined) query.set("strategy", options.strategy);
  const result = await read(options, query.size ? `${path}?${query}` : path) as ScannerMarket;
  if (result.groupAddress !== options.group || !result.review || result.review.authority !== result.authority ||
      (options.strategy !== undefined && result.strategy !== undefined && result.strategy !== options.strategy) ||
      !Array.isArray(result.legAddresses) || !Array.isArray(result.outcomeLabels) || !Array.isArray(result.reasons)) {
    throw new ScannerRequestError(502, "Market response did not match the selected group.");
  }
  return result;
}

export async function readScannerHistory(options: Options & { group: string; window?: MarketHistoryWindow; points?: number }): Promise<ScannerHistory> {
  const window = options.window ?? "24h";
  const query = new URLSearchParams({ window });
  if (options.points !== undefined) {
    if (!Number.isSafeInteger(options.points) || options.points < 2 || options.points > 720) throw new Error("Choose two to 720 history points.");
    query.set("points", options.points.toString());
  }
  const result = await read(options, `${marketPath(options.group)}/history?${query}`) as ScannerHistory;
  if (result.groupAddress !== options.group || result.window !== window || !Array.isArray(result.series) ||
      result.coverage !== "collected_observations_only" || result.series.some(point => point.groupAddress !== options.group)) {
    throw new ScannerRequestError(502, "History response did not match the requested group and time range.");
  }
  return result;
}

export async function readLastRecordedPrices(options: Options & { group: string }): Promise<HistoricalClosePrices> {
  const result = await read(options, `${marketPath(options.group)}/last-recorded-prices`) as HistoricalClosePrices;
  const price = result.price;
  if (result.groupAddress !== options.group || !Number.isSafeInteger(result.cutoffUnix) ||
      (price !== null && (!Number.isSafeInteger(price.observedAtUnix) || !/^\d+$/.test(price.slot) ||
        !Array.isArray(price.outcomeLabels) || !supportedOutcomeCount(price.outcomeLabels.length) || !Array.isArray(price.yesPrices) || price.yesPrices.length !== price.outcomeLabels.length ||
        price.yesPrices.some(value => !Number.isFinite(value) || value < 0 || value > 1)))) {
    throw new ScannerRequestError(502, "Historical prices did not match the selected market.");
  }
  return result;
}

export async function readBasketSizing(options: Options & {
  group: string; budgetsMicro: readonly bigint[]; slippageBps: number; strategy: Strategy; compare?: boolean;
}): Promise<ScannerSizing> {
  const { budgetsMicro, slippageBps, strategy } = options;
  if (budgetsMicro.length < 1 || budgetsMicro.length > 4 || new Set(budgetsMicro).size !== budgetsMicro.length ||
      !Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > 100) {
    throw new Error("Choose one to four distinct budgets and a supported slippage limit.");
  }
  const budgets = budgetsMicro.map(budgetParam);
  const query = new URLSearchParams({ slippageBps: slippageBps.toString(), strategy });
  if (options.compare) query.set("compare", "1");
  for (const budget of budgets) query.append("budget", budget);
  const result = await read(options, `${marketPath(options.group)}/size-analysis?${query}`) as ScannerSizing;
  const requestedScenariosMatch = Array.isArray(result.scenarios) && result.scenarios.length === budgets.length &&
    result.scenarios.every((scenario, index) => scenario.budgetMicro === budgets[index] && scenario.strategy === strategy);
  const benchmarkBudgets = [...new Set([...budgets, "5000000", "10000000", "25000000"])];
  const benchmarkScenariosMatch = Array.isArray(result.scenarios) && result.scenarios.length === benchmarkBudgets.length &&
    result.scenarios.every((scenario, index) => scenario.budgetMicro === benchmarkBudgets[index] && scenario.strategy === strategy);
  if (result.groupAddress !== options.group || result.strategy !== strategy || result.slippageBps !== slippageBps ||
      (!requestedScenariosMatch && !benchmarkScenariosMatch)) {
    throw new ScannerRequestError(502, "Sizing response did not match the requested strategy and budgets.");
  }
  if (options.compare) {
    const other = strategy === "no" ? "yes" : "no";
    if (result.comparison?.strategy !== other || !Array.isArray(result.comparison.scenarios) ||
        result.comparison.scenarios.length !== budgets.length ||
        result.comparison.scenarios.some((scenario, index) => scenario.strategy !== other || scenario.budgetMicro !== budgets[index])) {
      throw new ScannerRequestError(502, "Comparison did not match the requested budgets.");
    }
  }
  return result;
}

export type ScannerSizeView = { market: ScannerMarket; sizing: ScannerSizing | null; sizingError?: string };

/** Market and sizing data from one backend observation, including the same slot and expiry. */
export async function readBasketSizingView(options: Options & {
  group: string; budgetMicro: bigint; slippageBps: number; strategy: Strategy; compare?: boolean;
}): Promise<ScannerSizeView> {
  const { group, budgetMicro, slippageBps, strategy } = options;
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > 100) throw new Error("Choose a supported slippage limit.");
  const query = new URLSearchParams({ budget: budgetParam(budgetMicro), slippageBps: slippageBps.toString(), strategy });
  if (options.compare) query.set("compare", "1");
  const result = await read(options, `${marketPath(group)}/size-view?${query}`) as ScannerSizeView;
  if (!result.market || !Object.hasOwn(result, "sizing") || result.market.groupAddress !== group || !result.market.review || result.market.review.authority !== result.market.authority ||
      (result.sizing !== null && (result.sizing.groupAddress !== group || result.sizing.strategy !== strategy || result.sizing.slippageBps !== slippageBps ||
        result.market.slot !== result.sizing.slot || result.market.observedAtUnix !== result.sizing.observedAtUnix ||
        result.market.quoteValidUntilUnix !== result.sizing.validUntilUnix || !Array.isArray(result.sizing.scenarios)))) {
    throw new ScannerRequestError(502, "Market and sizing response did not share the requested observation.");
  }
  return result;
}

export async function readLastRecordedPricesBatch(options: Options & { groups: readonly string[] }): Promise<HistoricalClosePrices[]> {
  const groups = [...new Set(options.groups)];
  if (groups.length > 100 || groups.some(group => !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(group))) {
    throw new Error("Choose up to 100 canonical markets for historical prices.");
  }
  if (!groups.length) return [];
  const query = new URLSearchParams();
  groups.forEach(group => query.append("group", group));
  const result = await read(options, `/catalog/last-recorded-prices?${query}`) as { prices?: HistoricalClosePrices[] };
  if (!validRecordedPrices(result.prices, groups)) throw new ScannerRequestError(502, "Historical prices did not match the requested markets.");
  return result.prices;
}

/** Re-evaluate freshness while a response is displayed or after a tab regains focus. */
export function scannerQuoteIsCurrent(row: ScannerRow, nowUnix: number): boolean {
  if (row.quoteState !== "fresh") return false;
  const state = quoteFreshness(row.quotedAtUnix ?? undefined, row.quoteValidUntilUnix ?? undefined, nowUnix, SCANNER_MAX_AGE_SECONDS);
  return state === "fresh" || state === "expiring";
}

export async function readParityReport(options: Options): Promise<ParityReport> {
  const result = await read(options, "/catalog/parity");
  if (!validParityReport(result)) throw new ScannerRequestError(502, "Parity report response is invalid.");
  return result;
}

export async function readPublicStats(options: Options): Promise<PublicStats> {
  const result = await read(options, "/catalog/stats") as PublicStats;
  if (result.basis !== "finalized_receipts" || !Number.isSafeInteger(result.completedBaskets) || !/^\d+$/.test(result.tradedMicro ?? "") ||
      !Array.isArray(result.latestBaskets)) {
    throw new ScannerRequestError(502, "Activity figures response is invalid.");
  }
  return result;
}

/** Both ways to back each outcome of one market, sized to the same amount at risk, from one snapshot. */
export async function readOutcomeQuotes(options: Options & { group: string; amountMicro: bigint }): Promise<OutcomeQuoteView> {
  const { group, amountMicro } = options;
  if (amountMicro < 10_000n || amountMicro > MAX_BUDGET_MICRO) throw new Error("The amount is outside the supported range.");
  const result = await read(options, `${marketPath(group)}/outcomes?amount=${amountMicro}`) as OutcomeQuoteView;
  if (result?.groupAddress !== group || result.amountMicro !== amountMicro.toString() || !Array.isArray(result.outcomes) ||
      !Number.isSafeInteger(result.observedAtUnix) || !Number.isSafeInteger(result.validUntilUnix) ||
      result.outcomes.some((choice, index) => choice.leg !== index || choice.direct?.route !== "direct" || choice.indirect?.route !== "indirect")) {
    throw new ScannerRequestError(502, "Outcome prices did not match the requested market and amount.");
  }
  return result;
}

/** Both ways to back every outcome of every trading market, at one amount at risk. */
export async function readOutcomeBoard(options: Options & { amountMicro: bigint }): Promise<OutcomeBoardView> {
  const result = await read(options, `/outcome-board?amount=${options.amountMicro}`) as OutcomeBoardView;
  if (result?.amountMicro !== options.amountMicro.toString() || !Array.isArray(result.markets) ||
      result.markets.some(market => typeof market.name !== "string" || !Array.isArray(market.outcomes))) {
    throw new ScannerRequestError(502, "Outcome prices did not match the request.");
  }
  return result;
}
