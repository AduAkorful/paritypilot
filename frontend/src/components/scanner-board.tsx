"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { PRESET_BUDGETS_MICRO, type ScannerCatalog, type ScannerRow } from "@paritypilot/domain";
import { useQuoteClock } from "@/lib/quote-clock";
import { BasketQuoteSummary } from "@/components/basket-quote-summary";
import { Shell } from "@/components/shell";
import { backendUrl } from "@/lib/backend";
import { musdc } from "@/lib/money";
import { reasonLine, routeBudget } from "@/lib/rows";
import { readScannerCatalog } from "@/scanner/client";

export function ScannerBoard() {
  const budget = routeBudget(useSearchParams().get("budget"));
  const [refresh, setRefresh] = useState(0);
  const setBudget = (value: bigint) => {
    window.history.replaceState(null, "", `?budget=${value}`);
  };
  const catalog = useBoard(budget, refresh);
  const connection = catalog.phase === "ready" ? catalog.data.connection : catalog.phase === "error" ? "unavailable" : undefined;
  const freshRanking = connection === "current" && catalog.phase === "ready" ? catalog.data.protectedRanking : [];
  const [now, setNow] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, []);
  const ranked = freshRanking.filter(row => row.quoteValidUntilUnix !== null && row.quoteValidUntilUnix * 1000 > now);
  const currentDemo = catalog.phase === "ready" ? catalog.data.controlledGroupAddress : undefined;
  const demo = ranked.find(row => row.source === "controlled_demo" && row.lane === "short_expiry_demo" && row.quoteEligible && currentDemo === row.groupAddress);
  const demoRow = catalog.phase === "ready" ? catalog.data.groups.find(row => row.groupAddress === currentDemo) : undefined;
  const rankedGroups = new Set(ranked.map(row => row.groupAddress));
  const listed = catalog.phase === "ready" ? catalog.data.groups.filter(row => !rankedGroups.has(row.groupAddress)) : [];
  return (
    <Shell current="Scanner" step="board" connection={connection}>
      <h1 className="text-3xl font-medium">Opportunity scanner</h1>
      <div className="my-4 flex gap-2" role="group" aria-label="Budget in mUSDC">
        {PRESET_BUDGETS_MICRO.map(preset => (
          <button key={preset} type="button" aria-pressed={preset === budget} onClick={() => setBudget(preset)}
            className="rounded-full border border-line px-4 py-2 aria-pressed:border-rule">
            {musdc(preset)} mUSDC
          </button>
        ))}
      </div>
      {catalog.phase === "ready" && catalog.data.lastSuccessfulRefreshUnix !== null ? (
        <p className="mb-2 text-sm text-muted">Last verified refresh <time dateTime={new Date(catalog.data.lastSuccessfulRefreshUnix * 1000).toISOString()}>{new Date(catalog.data.lastSuccessfulRefreshUnix * 1000).toISOString().slice(11, 19)} UTC</time></p>
      ) : null}
      <button type="button" className="mb-4 text-sm text-rule" onClick={() => setRefresh(value => value + 1)}>Refresh markets</button>
      {demo ? (
        <Link className="block text-sm text-rule" href={`/market/${demo.groupAddress}?budget=${budget}`}>Try a live Devnet basket</Link>
      ) : currentDemo && connection === "current" ? (
        <p className="mb-3 text-sm text-muted">
          {demoRow ? `Controlled Devnet market · ${demoRow.lifecycle.replaceAll("_", " ")}. No qualifying live quote at this budget.`
            : "The current controlled Devnet market is awaiting a public review."}
        </p>
      ) : null}
      {catalog.phase === "loading" ? <p role="status">Reading the catalog.</p> : null}
      {catalog.phase === "missing" || catalog.phase === "error" ? (
        <p role="status">{catalog.phase === "missing" ? catalog.reason : catalog.message}</p>
      ) : null}
      {connection === "unavailable" ? <p role="status">Market data is unavailable.</p> : null}
      {connection === "stale" ? <p role="status">The catalog is stale. Quotes are withheld.</p> : null}
      {connection === "current" && !ranked.length ? (
        <p role="status">{listed.length ? "No current quotes qualify at this budget." : "No reviewed markets are listed."}</p>
      ) : null}
      {ranked.length > 0 ? <ol className="max-w-3xl">{ranked.map(row => <QuoteRow key={row.groupAddress} row={row} budget={budget} current />)}</ol> : null}
      {listed.length > 0 ? (
        <section className="mt-7 max-w-3xl">
          <h2 className="text-lg">{ranked.length ? "Other reviewed markets" : "Reviewed markets"}</h2>
          <ul>{listed.map(row => <QuoteRow key={row.groupAddress} row={row} budget={budget} current={connection === "current"} />)}</ul>
        </section>
      ) : null}
    </Shell>
  );
}

function QuoteRow({ row, budget, current }: { row: ScannerRow; budget: bigint; current: boolean }) {
  const expired = useQuoteClock(row.quoteValidUntilUnix);
  const figures = current && !expired && row.quoteState === "fresh";
  return (
    <li className="border-b border-line py-4">
      <Link href={`/market/${row.groupAddress}?budget=${budget}`} className="font-medium text-rule">{row.name}</Link>
      {row.source === "controlled_demo" ? <span className="ml-2 text-sm text-muted">Controlled devnet market</span> : null}
      {figures ? (
        <BasketQuoteSummary spend={row.spendMicro} payout={row.protectedPayoutMicro} protectedSurplus={row.protectedSurplusMicro}
          optimisticSurplus={row.optimisticSurplusMicro} expiresAt={row.quoteValidUntilUnix} />
      ) : <p className="mt-1 text-sm text-muted">{expired && row.quoteState === "fresh" ? "Quote expired." : reasonLine(row)}</p>}
      {figures && !row.quoteEligible ? <p className="mt-1 text-sm text-muted">{reasonLine(row)}</p> : null}
    </li>
  );
}

function useBoard(budget: bigint, refresh: number) {
  const [state, setState] = useState<
    | { phase: "loading" }
    | { phase: "missing"; reason: string }
    | { phase: "error"; message: string }
    | { phase: "ready"; data: ScannerCatalog }
  >({ phase: "loading" });
  useEffect(() => {
    const configured = backendUrl();
    if (!configured.ok) return;
    const ctrl = new AbortController();
    let generation = 0;
    const run = () => {
      const id = ++generation;
      readScannerCatalog({ backend: configured.origin, budgetMicro: budget, signal: ctrl.signal })
        .then((data) => { if (id === generation) setState({ phase: "ready", data }); })
        .catch((error: unknown) => {
          if (id !== generation || ctrl.signal.aborted) return;
          setState({ phase: "error", message: error instanceof Error && error.message ? error.message : "Market data is unavailable." });
        });
    };
    run();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") run(); }, 15_000);
    const resume = () => { if (document.visibilityState === "visible") run(); };
    document.addEventListener("visibilitychange", resume);
    return () => {
      generation += 1;
      ctrl.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [budget, refresh]);
  const configured = backendUrl();
  if (!configured.ok && state.phase === "loading") return { phase: "missing" as const, reason: configured.reason };
  return state.phase === "ready" && state.data.requestedBudgetMicro !== budget.toString() ? { phase: "loading" as const } : state;
}
