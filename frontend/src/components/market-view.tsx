"use client";

import Link from "next/link";
import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { type ScannerMarket } from "@paritypilot/domain";
import { HundredLine, OutcomeMark } from "@/components/hundred-line";
import { BasketQuoteSummary } from "@/components/basket-quote-summary";
import { LastRecordedPrices } from "@/components/last-recorded-prices";
import { Shell } from "@/components/shell";
import { backendUrl } from "@/lib/backend";
import { useQuoteClock } from "@/lib/quote-clock";
import { useLoad } from "@/lib/load";
import { musdc, surplusTone, yesPercent } from "@/lib/money";
import { reasonLine, routeBudget } from "@/lib/rows";
import { readScannerMarket } from "@/scanner/client";
import { readMarketAvailability } from "@/wallet/market-availability";
import { listenForMarketChanges } from "@/lib/live-events";

const MarketHistory = dynamic(() => import("@/components/market-history").then(module => module.MarketHistory), {
  loading: () => <p className="mt-8 text-sm text-muted">Market history loads when you reach it.</p>,
});

const hostedActions = [["buy", "Basket entry"], ["reduce", "Recovery sales"], ["claim", "Claims"]] as const;

export function MarketView({ group, initialMarket }: { group: string; initialMarket: ScannerMarket | null }) {
  const configured = backendUrl();
  const params = useSearchParams();
  const budget = routeBudget(params.get("budget"));
  const strategy = params.get("strategy") === "yes" ? "yes" : "no";
  const [refresh, setRefresh] = useState(0);
  const marketKey = `${group}:${budget}:${strategy}`;
  const market = useLoad(configured.ok ? marketKey : null, (signal) => {
    if (!configured.ok) return Promise.reject(new Error(configured.reason));
    return readScannerMarket({ backend: configured.origin, group, budgetMicro: budget, strategy, signal });
  }, refresh, initialMarket ? { key: marketKey, data: initialMarket } : undefined);
  useEffect(() => listenForMarketChanges(() => setRefresh(value => value + 1), group), [group]);
  const row = market.phase === "ready" ? market.data : null;
  return (
    <Shell current="Market" step={row && surplusTone(row.protectedSurplusMicro) === "text-surplus" && row.quoteState === "fresh" ? "market" : "board"} connection={row ? (row.quoteState === "stale" ? "stale" : row.quoteState === "unavailable" ? "unavailable" : "current") : undefined} group={row ? { address: row.groupAddress, name: row.name, budget } : null}>
      {market.phase === "loading" || market.phase === "idle" ? <p className="text-sm text-muted">Reading the market.</p> : null}
      {market.phase === "error" ? <Blocked name="This market" figure="—" body={market.message} /> : null}
      {!configured.ok ? <Blocked name="This market" figure="—" body={configured.reason} /> : null}
      {row ? <Open row={row} budget={budget} strategy={strategy} refresh={() => setRefresh(value => value + 1)} /> : null}
    </Shell>
  );
}

function Open({ row, budget, strategy, refresh }: { row: ScannerMarket; budget: bigint; strategy: "yes" | "no"; refresh: () => void }) {
  const configured = backendUrl();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [historyVisible, setHistoryVisible] = useState(false);
  const historyAnchor = useRef<HTMLDivElement>(null);
  const availability = useLoad(configured.ok && detailsOpen ? `${row.groupAddress}:${row.slot}` : null, signal => {
    if (!configured.ok) throw new Error(configured.reason);
    return readMarketAvailability(configured.origin, row.groupAddress, signal);
  });
  const expired = useQuoteClock(row.quoteValidUntilUnix);
  const priceExpired = useQuoteClock(row.priceObservedAtUnix === null ? null : row.priceObservedAtUnix + 5);
  const displayQuote = !expired && row.quoteState === "fresh";
  const showLivePrices = !priceExpired && row.figuresAreLive;
  const marketClosed = row.lifecycle !== "active" && row.lifecycle !== "pending_start";
  const positive = displayQuote && row.quoteEligible && surplusTone(row.protectedSurplusMicro) === "text-surplus";
  const evidence = row.review;
  useEffect(() => {
    const node = historyAnchor.current;
    if (!node || typeof IntersectionObserver === "undefined") { setHistoryVisible(true); return; }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { setHistoryVisible(true); observer.disconnect(); }
    }, { rootMargin: "500px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [row.groupAddress]);
  return (
    <div>
      <Link href={`/scanner?budget=${budget}&strategy=${strategy}`} className="text-sm text-rule">← Markets</Link>
      <div className="mt-6 flex flex-wrap items-start justify-between gap-4 border-b border-line pb-6">
        <div><p className="text-sm text-rule">{row.source === "controlled_demo" ? "Controlled Devnet market" : "Reviewed market"}</p><h1 className="mt-2 text-3xl font-medium tracking-tight sm:text-4xl">{row.name}</h1><p className="mt-2 text-sm text-muted">{row.lifecycle.replaceAll("_", " ")}</p></div>
        <dl className="flex flex-wrap gap-x-8 gap-y-3 text-sm"><div><dt className="text-muted">Market closes</dt><dd className="mt-1"><time dateTime={new Date(row.endUnix * 1000).toISOString()}>{new Date(row.endUnix * 1000).toLocaleString()}</time></dd></div><div><dt className="text-muted">Expected settlement</dt><dd className="mt-1">{evidence.expectedSettlement && evidence.settlementTimingSource ? <>{evidence.expectedSettlement} · <a href={evidence.settlementTimingSource} className="text-rule">Source</a></> : "Settlement timing unannounced"}</dd></div></dl>
      </div>
      <div className="mt-6 grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(20rem,0.8fr)]">
      <div className="order-2 min-w-0 lg:order-1">
      <h2 className="text-xl font-medium">Outcomes</h2>
      <p className="mt-2 max-w-xl text-sm leading-6 text-muted">A NO basket holds a position on each outcome. Under normal resolution, the two NO positions for outcomes that do not win pay out.</p>
      <ol className="mt-8 divide-y divide-line border-y border-line">
        {row.outcomeLabels.map((name, index) => (
          <li key={`${name}-${index}`} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-4 py-5">
            <OutcomeMark index={index} />
            <div className="min-w-0">
              <p className="truncate text-lg">{name}</p>
              <p className="text-sm text-muted">{row.lifecycle === "cancelled" ? "Cancelled" : row.winningLeg === index ? "Winning outcome" : row.legsFinalized?.[index] ? "Finalized" : "NO leg"}</p>
            </div>
            <p className="text-right">
              <span className="font-mono text-2xl">{showLivePrices && row.yesPrices ? yesPercent(row.yesPrices[index] ?? Number.NaN) ?? "—" : "—"}</span>
              <span className="block font-mono text-[11px] text-muted">% YES</span>
            </p>
          </li>
        ))}
      </ol>
      <div className="mt-6">
        <HundredLine prices={showLivePrices && row.yesPrices ? row.yesPrices.map(price => price * 100) : null} size="row" />
      </div>
      {marketClosed ? <LastRecordedPrices group={row.groupAddress} /> : null}
      <div ref={historyAnchor} className="min-h-8">{historyVisible ? <MarketHistory group={row.groupAddress} budget={budget} /> : <p className="mt-8 text-sm text-muted">Market history loads as you reach it.</p>}</div>
      <section className="mt-8 rounded-2xl border border-line p-5 text-sm"><h2 className="font-medium">Market rules</h2><p className="mt-3 leading-6 text-muted">{evidence.normalResolution}</p><h3 className="mt-4 font-medium">Cancellation</h3><p className="mt-2 leading-6 text-muted">{evidence.cancellationRules}</p><a href={evidence.rulesSource} className="mt-4 inline-block text-rule">Read reviewed rules ↗</a></section>
      <details className="mt-6 text-sm text-muted" onToggle={event => setDetailsOpen(event.currentTarget.open)}>
        <summary className="cursor-pointer text-ink">More market details</summary>
        <dl className="mt-4 max-w-xl space-y-4">
          <div><dt className="text-ink">Normal resolution</dt><dd>{evidence?.normalResolution ?? "The resolution terms are not on this record."}</dd></div>
          <div><dt className="text-ink">Market closes</dt><dd>{new Date(row.endUnix * 1000).toLocaleString()}</dd></div>
          <div><dt className="text-ink">Expected settlement</dt><dd>{evidence?.expectedSettlement && evidence.settlementTimingSource ? <>{evidence.expectedSettlement} · <a href={evidence.settlementTimingSource} className="text-rule">Source</a></> : "Settlement timing unannounced"}</dd></div>
          <div><dt className="text-ink">Cancellation</dt><dd>{evidence?.cancellationRules ?? "Cancellation terms are not on this record."}</dd></div>
          <div><dt className="text-ink">Authority</dt><dd className="break-all font-mono text-xs">{row.authority}</dd></div>
          <div><dt className="text-ink">Reviewed rules</dt><dd><a href={evidence.rulesSource} className="text-rule">Rules source</a> · {evidence.settlementEvidence}</dd></div>
        </dl>
        {availability.phase === "ready" ? <dl className="mt-4 max-w-xl space-y-2">
          {hostedActions.map(([action, label]) => <div key={action}>
            <dt className="text-ink">{label}</dt>
            <dd>{availability.data[action].enabled ? "Available" : availability.data[action].reason ?? "Unavailable"}</dd>
          </div>)}
        </dl> : null}
        <div className="mt-4 flex flex-wrap gap-4">
          <Link href={`/quality/${row.groupAddress}`} className="text-rule">Open the quality series</Link>
          <Link href={`/size/${row.groupAddress}?budget=${budget}&strategy=${strategy}`} className="text-rule">Change the budget</Link>
        </div>
      </details>
      </div>
      <section className="order-1 rounded-2xl border border-line bg-slip p-5 lg:sticky lg:top-6 lg:order-2">
        {marketClosed ? <>
          <p className="text-sm text-muted">Trading closed</p>
          <h2 className="mt-2 text-xl font-medium">Market record</h2>
          <p className="mt-3 text-sm leading-6 text-muted">Live quotes have ended. The outcome prices shown here are the last recorded values before the trading cutoff.</p>
          {row.lifecycle === "resolved" && row.winningLeg !== null ? <p className="mt-4 text-sm text-surplus">Resolved · {row.outcomeLabels[row.winningLeg]}</p> : null}
          {row.lifecycle === "cancelled" ? <p className="mt-4 text-sm text-muted">Cancelled · cancellation treatment is shown in the reviewed rules.</p> : null}
          {row.lifecycle === "resolution_pending" ? <p className="mt-4 text-sm text-muted">Resolution pending · final outcome not recorded yet.</p> : null}
          <Link href={`/scanner?budget=${budget}&strategy=${strategy}`} className="mt-6 block text-center text-sm text-rule">Back to markets</Link>
        </> : <>
          <p className="text-sm text-rule">{strategy.toUpperCase()} basket</p><h2 className="mt-2 text-xl font-medium">Quote at {musdc(budget)} mUSDC</h2>
          <BasketQuoteSummary spend={row.spendMicro} payout={row.protectedPayoutMicro} protectedSurplus={row.protectedSurplusMicro} optimisticSurplus={row.optimisticSurplusMicro} expiresAt={displayQuote ? row.quoteValidUntilUnix : null} status={displayQuote ? undefined : expired ? "Quote expired. Refresh to see current amounts." : reasonLine(row)} />
          {displayQuote && !positive ? <p className="mt-4 text-sm text-muted">{reasonLine(row)}</p> : null}
          <Link href={`/size/${row.groupAddress}?budget=${budget}&strategy=${strategy}`} className="mt-6 block rounded-xl bg-rule px-4 py-3 text-center text-sm font-medium text-paper">Size basket</Link>
          <button type="button" onClick={refresh} className="mt-4 w-full text-center text-sm text-rule">Refresh quote</button>
        </>}
      </section>
      </div>
    </div>
  );
}

function Blocked({ name, figure, body, prices = null, muted = false }: { name: string; figure: string; body: string; prices?: number[] | null; muted?: boolean }) {
  return (
    <div className="max-w-3xl">
      <p className="text-sm text-muted">Comparison</p>
      <h1 className="mt-2 text-4xl font-medium tracking-tight">{name}</h1>
      <p className={`mt-6 font-mono text-4xl tracking-tight sm:text-5xl ${figure === "Held" ? "text-held" : ""}`}>{figure}</p>
      <p className="mt-2 max-w-xl text-sm leading-6 text-muted">{body}</p>
      <div className="mt-6"><HundredLine prices={prices} muted={muted} size="row" /></div>
      <Link href="/scanner" className="mt-8 inline-block rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper">Back to the board</Link>
    </div>
  );
}
