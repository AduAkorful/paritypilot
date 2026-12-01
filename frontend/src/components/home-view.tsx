"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { DEFAULT_BUDGET_MICRO, MAX_BUDGET_MICRO, PRESET_BUDGETS_MICRO, type ScannerCatalog, type ScannerRow } from "@paritypilot/domain";
import { HundredLine, OutcomeMarks } from "@/components/hundred-line";
import { Shell } from "@/components/shell";
import { backendUrl } from "@/lib/backend";
import { musdc, signedMusdc, surplusTone, yesPercent } from "@/lib/money";
import { linePrices, showPrices } from "@/lib/rows";
import { readScannerCatalog } from "@/scanner/client";

function presetList(): string {
  const labels = PRESET_BUDGETS_MICRO.map((budget) => musdc(budget) ?? "");
  return `${labels.slice(0, -1).join(", ")}, or ${labels.at(-1)}`;
}

export function HomeView() {
  const catalog = useCatalog();
  const featured = catalog.phase === "ready" ? catalog.data.protectedRanking[0] ?? null : null;
  const comparison = catalog.phase === "ready" ? catalog.data.groups.find((row) => row.groupAddress !== featured?.groupAddress && surplusTone(row.protectedSurplusMicro) === "text-short") ?? null : null;
  const connection = catalog.phase === "ready" ? catalog.data.connection : catalog.phase === "error" ? "unavailable" : undefined;
  const sizeHref = featured ? `/size/${featured.groupAddress}` : "/scanner";
  const visible = featured ? showPrices(featured) : false;
  return (
    <Shell current="Home" step="start" connection={connection} group={featured ? { address: featured.groupAddress, name: featured.name } : null}>
      <div className="max-w-3xl">
        <h1 className="text-4xl font-medium tracking-tight sm:text-5xl">One market. Three outcomes. One basket.</h1>
        <p className="mt-4 max-w-2xl text-base leading-7 text-muted">
          ParityPilot buys NO on every outcome. If exactly one outcome wins, the other two pay. The surplus is what remains after the most expensive leg. This site reads that basket. A click here does not send a transaction.
        </p>
        <div className="mt-6 flex flex-wrap gap-3">
          <Link href="/scanner" className="rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper">Open the scanner</Link>
          <Link href="/tour" className="rounded-2xl border border-line px-4 py-3 text-sm">Take the tour</Link>
        </div>
      </div>
      <section className="mt-8 max-w-3xl">
        <HundredLine prices={featured ? linePrices(featured) : null} muted={Boolean(featured && !visible && linePrices(featured))} size="chart" />
        {featured && visible && featured.yesPrices ? (
          <div className="mt-4">
            <OutcomeMarks names={featured.outcomeLabels} percents={featured.yesPrices.map(yesPercent)} />
          </div>
        ) : null}
        <p className="mt-3 max-w-2xl text-sm leading-6 text-muted">{priceSentence(catalog.phase, featured)}</p>
      </section>
      <section className="panel mt-6 max-w-3xl rounded-[28px] p-5 sm:p-6">
        <div className="grid gap-6 sm:grid-cols-2 sm:gap-0">
          <div className="sm:pr-8">
            <h2 className="text-sm text-muted">Protected surplus</h2>
            <p className={`mt-2 break-all font-mono text-4xl ${featured ? surplusTone(featured.protectedSurplusMicro) : "text-muted"}`}>{featured ? signedMusdc(featured.protectedSurplusMicro) ?? "—" : catalog.phase === "loading" ? "Reading" : "—"}</p>
            <p className="mt-3 text-sm leading-6">{protectedSentence(catalog, featured)}</p>
          </div>
          <div className="border-t border-line pt-6 sm:border-t-0 sm:border-l sm:pt-0 sm:pl-8">
            <h2 className="text-sm text-muted">Optimistic surplus</h2>
            <p className="mt-2 break-all font-mono text-4xl">{featured ? signedMusdc(featured.optimisticSurplusMicro) ?? "—" : "—"}</p>
            <p className="mt-3 text-sm leading-6 text-muted">{optimisticSentence(featured, comparison)}</p>
          </div>
        </div>
      </section>
      <section className="mt-10 max-w-3xl">
        <h2 className="text-lg font-medium">Go through it in this order</h2>
        <ol className="mt-3">
          {[
            ["Read the board", "The scanner ranks by protected surplus. A market qualifies only when that figure is positive.", "/scanner", "Open the scanner"],
            ["Size the quote", `Try ${presetList()} mUSDC, or type your own amount up to ${musdc(MAX_BUDGET_MICRO)}. The scanner keeps the ${musdc(DEFAULT_BUDGET_MICRO)} catalog figure while you do.`, sizeHref, featured ? `Size ${featured.name}` : "Size a quote"],
            ["Keep a guest key in this browser", "Explore, a guest key, and Phantom are separate. The guest key stays here. The server cannot restore it. Devnet test assets have no monetary value.", `/wallet?from=${encodeURIComponent(sizeHref)}`, "Open a wallet"],
            ["Approve one leg at a time", "Each approval is its own signature. Public trading is off, and atomic execution is unavailable.", featured ? `/review?group=${featured.groupAddress}` : "/review", "Open the rehearsal"],
            ["Claim the wallet’s full balance", "One claim settles the wallet’s full YES and NO on that market. It is not a slice of one basket. FIFO then attributes the receipt across baskets that share the mint.", "/soon", "Read the claim rule"],
          ].map(([title, body, href, action], index) => (
            <li key={title} className="grid gap-3 border-t border-line py-4 sm:grid-cols-[2rem_1fr_auto] sm:items-start">
              <span className="font-mono text-sm text-muted">{index + 1}</span>
              <div className="min-w-0">
                <h3 className="text-sm font-medium">{title}</h3>
                <p className="mt-1 max-w-xl text-sm leading-6 text-muted">{body}</p>
              </div>
              <Link href={href} className="text-sm text-rule sm:pt-0.5">{action}</Link>
            </li>
          ))}
        </ol>
      </section>
      <section className="panel mt-8 max-w-3xl rounded-[28px] p-5">
        <h2 className="text-lg font-medium">How color is used</h2>
        <dl className="mt-4 divide-y divide-line text-sm">
          <div className="grid gap-2 py-3 sm:grid-cols-[7rem_1fr]"><dt className="text-surplus">Green</dt><dd>A positive protected surplus.</dd></div>
          <div className="grid gap-2 py-3 sm:grid-cols-[7rem_1fr]"><dt className="text-short">Rose</dt><dd>A negative protected surplus, or a failed leg.</dd></div>
          <div className="grid gap-2 py-3 sm:grid-cols-[7rem_1fr]"><dt className="text-held">Amber</dt><dd>A quote that is stale, cut off, unknown, or held.</dd></div>
          <div className="grid gap-2 py-3 sm:grid-cols-[7rem_1fr]"><dt>Ink</dt><dd className="text-muted">Optimistic surplus, realized surplus, and ordinary figures. A larger realized number stays ink.</dd></div>
        </dl>
        <Link href="/soon" className="mt-2 inline-block text-sm text-rule">Help keeps this reading</Link>
      </section>
    </Shell>
  );
}

function priceSentence(phase: ReturnType<typeof useCatalog>["phase"], row: ScannerRow | null): string {
  if (phase === "loading") return "Reading the catalog. The mark at 100 stays fixed.";
  if (phase === "missing" || phase === "error") return "The catalog did not load. The mark at 100 stays fixed, and there is no price sum to invent.";
  if (!row) return "Nothing on the board has a positive protected surplus. The mark at 100 stays fixed.";
  if (!showPrices(row) || !row.yesPrices) return `${row.name} is on the board. Its YES prices stay hidden, and they are not the basket quote.`;
  const labels = row.outcomeLabels.map((name, index) => `${name} ${yesPercent(row.yesPrices![index] ?? Number.NaN) ?? "—"}`).join(", ");
  return `${row.name}’s YES prices are ${labels}. ${row.yesPriceSum === null ? "The sum is unavailable." : `They sum to ${trimSum(row.yesPriceSum)}.`} The mark at 100 stays fixed. Those prices are not the basket quote.`;
}

function trimSum(sum: number): string {
  const percent = Math.round(sum * 1_000_000) / 10_000;
  return `${percent.toFixed(4).replace(/0+$/, "").replace(/\.$/, "")}%`;
}

function protectedSentence(catalog: ReturnType<typeof useCatalog>, row: ScannerRow | null): string {
  if (catalog.phase === "missing") return catalog.reason;
  if (catalog.phase === "error") return catalog.message;
  if (catalog.phase === "loading") return "The ranking is still loading. This is not a surplus of zero.";
  if (!row || !row.protectedSurplusMicro) return "Nothing qualifies at this catalog budget. A missing figure is not zero.";
  const budget = musdc(catalog.data.requestedBudgetMicro);
  const surplus = musdc(row.protectedSurplusMicro);
  const bps = row.protectedReturnBps;
  return `This is the ranking. At a ${budget} mUSDC budget, ${row.name} clears the spend by ${surplus} mUSDC${bps ? `, which is ${bps} bps` : ""}. Green means this figure is positive.`;
}

function optimisticSentence(row: ScannerRow | null, comparison: ScannerRow | null): string {
  if (!row) return "It sits beside the ranking, in ink. A positive optimistic figure does not qualify a market.";
  if (!comparison || !comparison.optimisticSurplusMicro || !comparison.protectedSurplusMicro) {
    return "The same basket if the expected fills arrive. It sits beside the ranking, in ink, and does not qualify the row.";
  }
  return `The same basket if the expected fills arrive. It sits beside the ranking, in ink. ${comparison.name}’s optimistic figure is ${signedMusdc(comparison.optimisticSurplusMicro)}, and ${comparison.name} still does not qualify, because its protected surplus is ${signedMusdc(comparison.protectedSurplusMicro)}.`;
}

function useCatalog() {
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
      readScannerCatalog({ backend: configured.origin, budgetMicro: DEFAULT_BUDGET_MICRO, signal: ctrl.signal })
        .then((data) => { if (id === generation) setState({ phase: "ready", data }); })
        .catch((error: unknown) => {
          if (id !== generation || ctrl.signal.aborted) return;
          setState({ phase: "error", message: error instanceof Error && error.message ? error.message : "Market data is unavailable." });
        });
    };
    run();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") run(); }, 15_000);
    return () => { generation += 1; ctrl.abort(); window.clearInterval(timer); };
  }, []);
  const configured = backendUrl();
  if (!configured.ok && state.phase === "loading") return { phase: "missing" as const, reason: configured.reason };
  return state;
}
