import "server-only";

import { DEFAULT_BUDGET_MICRO, MAX_BUDGET_MICRO, type HistoricalClosePrices, type ParityReport, type ScannerCatalog, type ScannerMarket, type Strategy } from "@paritypilot/domain";
import { backendOrigin } from "../backend-origin";
import type { ScannerSizeView } from "./client";
import { validParityReport, validRecordedPrices } from "./validate";

function configuredOrigin(): string | null {
  const value = process.env.NEXT_PUBLIC_BACKEND_URL;
  if (!value) return null;
  try { return backendOrigin(value); } catch { return null; }
}

function selectedBudget(value: string | undefined): bigint {
  if (!value || !/^[1-9][0-9]{0,8}$/.test(value)) return DEFAULT_BUDGET_MICRO;
  const budget = BigInt(value);
  return budget >= 3n && budget <= MAX_BUDGET_MICRO ? budget : DEFAULT_BUDGET_MICRO;
}

function selectedStrategy(value: string | undefined): "both" | Strategy {
  return value === "yes" || value === "no" ? value : "both";
}

async function read<T>(path: string): Promise<T | null> {
  const origin = configuredOrigin();
  if (!origin) return null;
  const started = performance.now();
  let outcome = "network_error";
  let status = 0;
  try {
    const response = await fetch(new URL(path, origin), { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(1_500) });
    status = response.status;
    if (!response.ok) {
      outcome = "http_error";
      return null;
    }
    const body = await response.json() as T;
    outcome = "ok";
    return body;
  } catch {
    return null;
  } finally {
    if (process.env.NODE_ENV === "production") {
      console.info(JSON.stringify({
        event: "paritypilot_ssr_api",
        api: serverPerformanceApi(new URL(path, origin).pathname),
        durationMs: Math.round((performance.now() - started) * 100) / 100,
        status,
        outcome,
      }));
    }
  }
}

function serverPerformanceApi(pathname: string): "catalog" | "market" | "sizing" | "other" {
  if (pathname === "/catalog") return "catalog";
  if (/\/size-(?:analysis|view)$/.test(pathname)) return "sizing";
  if (pathname === "/catalog/parity" || pathname === "/catalog/last-recorded-prices") return "other";
  if (/^\/catalog\/[^/]+$/.test(pathname)) return "market";
  return "other";
}

export function initialScannerRequest(search: Record<string, string | string[] | undefined>) {
  const budgetMicro = selectedBudget(typeof search.budget === "string" ? search.budget : undefined);
  const strategy = selectedStrategy(typeof search.strategy === "string" ? search.strategy : undefined);
  return { budgetMicro, strategy, key: `${budgetMicro}:${strategy}` };
}

export async function loadInitialScannerCatalog(search: Record<string, string | string[] | undefined>): Promise<ScannerCatalog | null> {
  const request = initialScannerRequest(search);
  const query = new URLSearchParams({ budget: request.budgetMicro.toString(), strategy: request.strategy });
  const data = await read<ScannerCatalog>(`/catalog?${query}`);
  if (!data || data.requestedBudgetMicro !== request.budgetMicro.toString() || data.requestedStrategy !== request.strategy ||
      !Array.isArray(data.groups) || !Array.isArray(data.protectedRanking) ||
      data.groups.some(row => row.budgetMicro !== null && row.budgetMicro !== request.budgetMicro.toString())) return null;
  return data;
}

export async function loadInitialMarket(group: string, search: Record<string, string | string[] | undefined>): Promise<ScannerMarket | null> {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(group)) return null;
  const budget = selectedBudget(typeof search.budget === "string" ? search.budget : undefined);
  const selected = selectedStrategy(typeof search.strategy === "string" ? search.strategy : undefined);
  const strategy = selected === "yes" ? "yes" : "no";
  const query = new URLSearchParams({ budget: budget.toString(), strategy });
  const data = await read<ScannerMarket>(`/catalog/${encodeURIComponent(group)}?${query}`);
  const sideMatches = data !== null && (data.strategy === strategy || (data.strategy === undefined && data.budgetMicro === null && data.spendMicro === null));
  return data?.groupAddress === group && data.review?.authority === data.authority && sideMatches && Array.isArray(data.outcomeLabels) ? data : null;
}

export async function loadInitialSizeView(group: string, search: Record<string, string | string[] | undefined>): Promise<{ key: string; data: ScannerSizeView } | null> {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(group)) return null;
  const budgetMicro = selectedBudget(typeof search.budget === "string" ? search.budget : undefined);
  const strategy: Strategy = selectedStrategy(typeof search.strategy === "string" ? search.strategy : undefined) === "yes" ? "yes" : "no";
  const query = new URLSearchParams({ budget: budgetMicro.toString(), slippageBps: "100", strategy, compare: "1" });
  const data = await read<ScannerSizeView>(`/catalog/${encodeURIComponent(group)}/size-view?${query}`);
  if (!data?.market || !Object.hasOwn(data, "sizing") || data.market.groupAddress !== group ||
      (data.sizing && (data.sizing.groupAddress !== group || data.sizing.strategy !== strategy || data.market.slot !== data.sizing.slot ||
        data.market.observedAtUnix !== data.sizing.observedAtUnix || data.market.quoteValidUntilUnix !== data.sizing.validUntilUnix))) return null;
  return { key: `${group}:${budgetMicro}:${strategy}`, data };
}

const RECORDED_BATCH = 100;

/** `recorded` is null when the last recorded prices could not be read here; the browser then reads them itself. */
export type InitialParity = { report: ParityReport; recorded: HistoricalClosePrices[] | null };

/** Monitor's first load: the report and, for closed markets, their last recorded prices, read beside the page instead of after it. */
export async function loadInitialParity(): Promise<InitialParity | null> {
  const report = await read<unknown>("/catalog/parity");
  if (!validParityReport(report)) return null;
  const closed = report.markets.filter(market => !market.open).map(market => market.groupAddress);
  if (closed.length === 0) return { report, recorded: [] };
  if (closed.length > RECORDED_BATCH) return { report, recorded: null };
  const query = new URLSearchParams();
  closed.forEach(group => query.append("group", group));
  const body = await read<{ prices?: unknown }>(`/catalog/last-recorded-prices?${query}`);
  return { report, recorded: validRecordedPrices(body?.prices, closed) ? body.prices : null };
}
