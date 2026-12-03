"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { PRESET_BUDGETS_MICRO, type HistoricalClosePrices, type ScannerCatalog, type ScannerRow } from "@paritypilot/domain";
import { useClockMs, useQuoteClock } from "@/lib/quote-clock";
import { BasketQuoteSummary } from "@/components/basket-quote-summary";
import { LastRecordedPrices } from "@/components/last-recorded-prices";
import { Shell } from "@/components/shell";
import { backendUrl } from "@/lib/backend";
import { reasonLine, routeBudget } from "@/lib/rows";
import { readLastRecordedPricesBatch, readScannerCatalog } from "@/scanner/client";
import { listenForMarketChanges } from "@/lib/live-events";
import type { SeededLoad } from "@/lib/load";

export function ScannerBoard({ initial }: { initial: SeededLoad<ScannerCatalog | null> }) {
  const params = useSearchParams();
  const budget = routeBudget(params.get("budget"));
  const sides = params.get("strategy");
  const strategy = sides === "yes" || sides === "no" ? sides : "both";
  const [refresh, setRefresh] = useState(0);
  const setBudget = (value: bigint) => {
    window.history.replaceState(null, "", `?budget=${value}&strategy=${strategy}`);
  };
  const catalog = useBoard(budget, refresh, strategy, initial);
  const connection = catalog.phase === "ready" ? catalog.data.connection : catalog.phase === "error" ? "unavailable" : undefined;
  const listed = catalog.phase === "ready" ? catalog.data.groups : [];
  const clock = useClockMs();
  const now = clock || (catalog.phase === "ready" ? catalog.data.asOfUnix * 1000 : 0);
  const ranked = connection === "current" && catalog.phase === "ready" ? catalog.data.protectedRanking.filter(row =>
    row.quoteValidUntilUnix !== null && row.quoteValidUntilUnix * 1000 > now) : [];
  const qualifying = new Map(ranked.map(row => [row.groupAddress, row]));
  const active = listed.filter(row => row.lifecycle === "active" || row.lifecycle === "pending_start");
  const past = listed.filter(row => row.lifecycle !== "active" && row.lifecycle !== "pending_start");
  const pastKey = past.map(row => row.groupAddress).join(",");
  const [pastPricesState, setPastPrices] = useState<{ key: string; data: Map<string, HistoricalClosePrices> }>(() => ({ key: "", data: new Map() }));
  const pastPrices = pastPricesState.key === pastKey ? pastPricesState.data : new Map<string, HistoricalClosePrices>();
  useEffect(() => {
    if (!pastKey || catalog.phase !== "ready") return;
    const configured = backendUrl();
    if (!configured.ok) return;
    const groups = pastKey.split(",");
    const controller = new AbortController();
    let current = true;
    void (async () => {
      const results = new Map<string, HistoricalClosePrices>();
      try {
        for (let offset = 0; offset < groups.length; offset += 100) {
          const batch = await readLastRecordedPricesBatch({ backend: configured.origin, groups: groups.slice(offset, offset + 100), signal: controller.signal });
          batch.forEach(item => results.set(item.groupAddress, item));
          if (!current) return;
          setPastPrices({ key: pastKey, data: new Map(results) });
        }
      } catch { /* Past prices are supplementary; the current market board remains usable. */ }
    })();
    return () => { current = false; controller.abort(); };
  }, [pastKey, catalog.phase]);
  return (
    <Shell current="Scanner" step="board" connection={connection}>
      <div className="flex flex-wrap items-end justify-between gap-5 border-b border-line pb-6 pt-3">
      <div><p className="text-sm text-rule">Markets</p><h1 className="mt-2 text-3xl font-medium tracking-tight sm:text-4xl">Find a basket</h1><p className="mt-2 max-w-xl text-sm leading-6 text-muted">Compare reviewed three-outcome markets by protected surplus at your chosen budget.</p></div>
      <div><p className="mb-2 text-xs text-muted">Basket budget · mUSDC</p><div className="flex flex-wrap gap-2" role="group" aria-label="Budget in mUSDC">
        {PRESET_BUDGETS_MICRO.map(preset => (
          <button key={preset} type="button" aria-pressed={preset === budget} onClick={() => setBudget(preset)}
            className="rounded-lg border border-line px-4 py-2 text-sm aria-pressed:border-rule aria-pressed:bg-rule/10 aria-pressed:text-rule">
            {preset / 1_000_000n}
          </button>
        ))}
      </div></div></div>
      <nav aria-label="Basket side" className="mt-4 flex gap-4 text-sm text-rule">
        {(["both", "yes", "no"] as const).map(side => <Link key={side} aria-current={side === strategy ? "page" : undefined} href={`/scanner?budget=${budget}&strategy=${side}`}>{side === "both" ? "Both sides" : side.toUpperCase()}</Link>)}
      </nav>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
      {catalog.phase === "ready" && catalog.data.lastSuccessfulRefreshUnix !== null ? (
        <p className="text-sm text-muted">Last verified refresh <time dateTime={new Date(catalog.data.lastSuccessfulRefreshUnix * 1000).toISOString()}>{new Date(catalog.data.lastSuccessfulRefreshUnix * 1000).toISOString().replace("T", " ").slice(0, 19)} UTC</time>
          {connection === "stale" || connection === "unavailable" ? <span role="status"> · Market data is {connection === "stale" ? "out of date" : "unavailable"}</span> : null}</p>
      ) : null}
      <button type="button" className="text-sm text-rule" onClick={() => setRefresh(value => value + 1)}>Refresh markets ↻</button></div>
      {catalog.phase === "loading" ? <p role="status">Reading the catalog.</p> : null}
      {!listed.length && (catalog.phase === "missing" || catalog.phase === "error" || connection === "unavailable" || connection === "stale") ? (
        <div role="status" className="mt-7 rounded-2xl border border-held/40 bg-slip p-6"><h2 className="text-lg font-medium">Market data is {connection === "stale" ? "out of date" : "unavailable"}</h2><p className="mt-2 text-sm leading-6 text-muted">Current quotes are unavailable. Refresh the markets.</p><Link className="mt-4 inline-block text-sm text-rule" href="/">About baskets →</Link></div>
      ) : null}
      {connection === "current" && !listed.length ? (
        <div role="status" className="mt-7 rounded-2xl border border-line bg-slip p-6"><h2 className="text-lg font-medium">No reviewed markets are listed</h2><p className="mt-2 text-sm leading-6 text-muted">Check back for reviewed markets, or explore how a basket works.</p><Link className="mt-4 inline-block text-sm text-muted" href="/">About baskets →</Link></div>
      ) : null}
      {active.length > 0 ? <section className="mt-8" aria-labelledby="active-markets"><div className="flex flex-wrap items-baseline justify-between gap-3"><div><h2 id="active-markets" className="text-lg font-medium">Active reviewed markets</h2><p role="status" className="min-h-5 text-sm text-muted">{connection !== "current" ? "Waiting for market data" : ranked.length ? `${ranked.length} ${ranked.length === 1 ? "basket qualifies" : "baskets qualify"} at this budget` : "No qualifying live quotes at this budget"}</p></div><Link className="text-sm text-rule" href={PRESET_BUDGETS_MICRO.some(preset => preset === budget) ? `/inbox?tab=settings&budget=${budget}` : "/inbox?tab=settings"}>Set an opportunity alert →</Link></div><ul className="mt-3 space-y-3">{active.map(row => <QuoteRow key={row.groupAddress} row={qualifying.get(row.groupAddress) ?? row} budget={budget} current={connection === "current"} qualifying={qualifying.has(row.groupAddress)} />)}</ul></section> : null}
      {past.length > 0 ? <section className="mt-8"><h2 className="text-lg font-medium">Recent settlements and past markets</h2><ul className="mt-3 space-y-3">{past.map(row => <QuoteRow key={row.groupAddress} row={row} budget={budget} current={connection === "current"} historical={pastPrices.get(row.groupAddress)} />)}</ul></section> : null}
    </Shell>
  );
}

function QuoteRow({ row, budget, current, qualifying = false, historical }: { row: ScannerRow; budget: bigint; current: boolean; qualifying?: boolean; historical?: HistoricalClosePrices }) {
  const expired = useQuoteClock(row.quoteValidUntilUnix);
  const active = row.lifecycle === "active";
  const figures = active && current && !expired && row.quoteState === "fresh" && row.quoteValidUntilUnix !== null;
  const quoteStatus = !current ? "Market data is unavailable. Waiting for a fresh quote." : expired || row.quoteState === "stale" ? "Waiting for a fresh quote." : reasonLine(row);
  const side = row.strategy ?? "no";
  return (
    <li className="market-row rounded-2xl border border-line bg-slip p-5">
      <div className="flex flex-wrap items-start justify-between gap-3"><div><Link href={`/market/${row.groupAddress}?budget=${budget}&strategy=${side}`} className="text-lg font-medium hover:text-rule">{row.name}</Link><p className="mt-1 text-xs text-muted">{row.source === "controlled_demo" ? "Controlled Devnet market" : "Reviewed market"} · {row.lifecycle.replaceAll("_", " ")} · Closes <time dateTime={new Date(row.endUnix * 1000).toISOString()}>{new Date(row.endUnix * 1000).toISOString().replace("T", " ").slice(0, 16)} UTC</time></p></div><Link className="rounded-lg border border-line px-3 py-2 text-sm text-rule hover:border-rule" href={`${active ? "/size" : "/market"}/${row.groupAddress}?budget=${budget}&strategy=${side}`}>{active ? "Size basket →" : "View market →"}</Link></div>
      {active ? <>
        <p className={`mt-3 text-xs ${figures && qualifying ? "text-surplus" : "text-muted"}`}>{figures && qualifying ? `${side.toUpperCase()} basket qualifies` : `${side.toUpperCase()} basket`}</p>
        <BasketQuoteSummary spend={row.spendMicro} payout={row.protectedPayoutMicro} protectedSurplus={row.protectedSurplusMicro}
          optimisticSurplus={row.optimisticSurplusMicro} expiresAt={figures ? row.quoteValidUntilUnix : null} status={figures ? undefined : quoteStatus} />
        {figures && !row.quoteEligible ? <p className="mt-1 text-sm text-muted">{reasonLine(row)}</p> : null}
      </> : row.lifecycle === "pending_start" ? <p className="mt-4 text-sm text-muted">Trading has not opened yet. {reasonLine(row)}</p> : <>
        <LastRecordedPrices group={row.groupAddress} compact initial={historical} />
        {row.lifecycle === "resolved" && row.winningLeg !== null ? <p className="mt-3 text-sm text-surplus">Resolved · {row.outcomeLabels[row.winningLeg]}</p> : null}
        {row.lifecycle === "cancelled" ? <p className="mt-3 text-sm text-muted">Cancelled · no normal winning outcome</p> : null}
      </>}
    </li>
  );
}

function useBoard(budget: bigint, refresh: number, strategy: "yes" | "no" | "both", initial: SeededLoad<ScannerCatalog | null>) {
  const requestKey = `${budget}:${strategy}`;
  const seedMatches = initial.key === requestKey && initial.data !== null && initial.data.requestedBudgetMicro === budget.toString() && initial.data.requestedStrategy === strategy;
  const [state, setState] = useState<
    | { phase: "loading" }
    | { phase: "missing"; reason: string }
    | { phase: "error"; message: string }
    | { phase: "ready"; data: ScannerCatalog }
  >(seedMatches ? { phase: "ready", data: initial.data! } : { phase: "loading" });
  const seededKey = useRef<string | null>(null);
  useEffect(() => {
    const configured = backendUrl();
    if (!configured.ok) return;
    const ctrl = new AbortController();
    let generation = 0;
    let inFlight = false;
    let refreshAfterFlight = false;
    const run = () => {
      if (inFlight) { refreshAfterFlight = true; return; }
      inFlight = true;
      const id = ++generation;
      readScannerCatalog({ backend: configured.origin, budgetMicro: budget, strategy, signal: ctrl.signal })
        .then((data) => {
          if (id !== generation) return;
          setState(previous => {
            const prior = previous.phase === "ready" && previous.data.requestedBudgetMicro === data.requestedBudgetMicro &&
              previous.data.requestedStrategy === data.requestedStrategy ? previous.data : undefined;
            const byAddress = new Map((data.connection !== "current" && !data.groups.length ? prior?.groups ?? [] : data.groups)
              .map(row => [row.groupAddress, row]));
            const order = new Set([
              ...(data.connection === "current" ? data.protectedRanking.map(row => row.groupAddress) : []),
              ...(prior?.groups.map(row => row.groupAddress) ?? []),
              ...byAddress.keys(),
            ]);
            return { phase: "ready", data: { ...data, groups: [...order].flatMap(address => byAddress.get(address) ?? []) } };
          });
        })
        .catch((error: unknown) => {
          if (id !== generation || ctrl.signal.aborted) return;
          setState(previous => previous.phase === "ready" && previous.data.requestedBudgetMicro === budget.toString() && previous.data.requestedStrategy === strategy
            ? { phase: "ready", data: { ...previous.data, connection: "unavailable", protectedRanking: [] } }
            : { phase: "error", message: error instanceof Error && error.message ? error.message : "Market data is unavailable." });
        }).finally(() => {
          inFlight = false;
          if (refreshAfterFlight && !ctrl.signal.aborted) { refreshAfterFlight = false; run(); }
        });
    };
    const useSeed = seedMatches && seededKey.current !== requestKey && refresh === 0;
    if (useSeed) seededKey.current = requestKey;
    else run();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") run(); }, 15_000);
    const stopListening = listenForMarketChanges(run);
    const resume = () => { if (document.visibilityState === "visible") run(); };
    document.addEventListener("visibilitychange", resume);
    return () => {
      generation += 1;
      ctrl.abort();
      window.clearInterval(timer);
      stopListening();
      document.removeEventListener("visibilitychange", resume);
    };
  }, [budget, refresh, strategy, requestKey, seedMatches, initial.data]);
  const configured = backendUrl();
  if (!configured.ok && state.phase === "loading") return { phase: "missing" as const, reason: configured.reason };
  return state.phase === "ready" && (state.data.requestedBudgetMicro !== budget.toString() || state.data.requestedStrategy !== strategy) ? { phase: "loading" as const } : state;
}
