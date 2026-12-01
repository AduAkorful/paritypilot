"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { type ScannerMarket } from "@paritypilot/domain";
import { HundredLine, OutcomeMark } from "@/components/hundred-line";
import { Shell } from "@/components/shell";
import { backendUrl } from "@/lib/backend";
import { useQuoteClock } from "@/lib/quote-clock";
import { useLoad } from "@/lib/load";
import { musdc, signedMusdc, surplusTone, yesPercent } from "@/lib/money";
import { reasonLine, routeBudget } from "@/lib/rows";
import { readScannerMarket } from "@/scanner/client";
import { readMarketAvailability } from "@/wallet/market-availability";

const hostedActions = [["buy", "Basket entry"], ["reduce", "Recovery sales"], ["claim", "Claims"]] as const;

export function MarketView({ group }: { group: string }) {
  const configured = backendUrl();
  const budget = routeBudget(useSearchParams().get("budget"));
  const [refresh, setRefresh] = useState(0);
  const market = useLoad(configured.ok ? `${group}:${budget}:${refresh}` : null, (signal) => {
    if (!configured.ok) return Promise.reject(new Error(configured.reason));
    return readScannerMarket({ backend: configured.origin, group, budgetMicro: budget, signal });
  });
  const row = market.phase === "ready" ? market.data : null;
  return (
    <Shell current="Market" step={row && surplusTone(row.protectedSurplusMicro) === "text-surplus" && row.quoteState === "fresh" ? "market" : "board"} connection={row ? (row.quoteState === "stale" ? "stale" : row.quoteState === "unavailable" ? "unavailable" : "current") : undefined} group={row ? { address: row.groupAddress, name: row.name, budget } : null}>
      {market.phase === "loading" || market.phase === "idle" ? <p className="text-sm text-muted">Reading the market.</p> : null}
      {market.phase === "error" ? <Blocked name="This market" figure="—" body={market.message} /> : null}
      {!configured.ok ? <Blocked name="This market" figure="—" body={configured.reason} /> : null}
      {row ? <Open row={row} budget={budget} refresh={() => setRefresh(value => value + 1)} /> : null}
    </Shell>
  );
}

function Open({ row, budget, refresh }: { row: ScannerMarket; budget: bigint; refresh: () => void }) {
  const configured = backendUrl();
  const availability = useLoad(configured.ok ? `${row.groupAddress}:${row.slot}` : null, signal => {
    if (!configured.ok) throw new Error(configured.reason);
    return readMarketAvailability(configured.origin, row.groupAddress, signal);
  });
  const expired = useQuoteClock(row.quoteValidUntilUnix);
  const priceExpired = useQuoteClock(row.priceObservedAtUnix === null ? null : row.priceObservedAtUnix + 5);
  const displayQuote = !expired && row.quoteState === "fresh";
  const showLivePrices = !priceExpired && row.figuresAreLive;
  const positive = displayQuote && row.quoteEligible && surplusTone(row.protectedSurplusMicro) === "text-surplus";
  const evidence = row.review;
  return (
    <div className="max-w-3xl">
      <p className="text-sm text-muted">{row.name} · {row.lifecycle.replaceAll("_", " ")}</p>
      {row.source === "controlled_demo" ? <p className="text-sm text-muted">{row.lane === "short_expiry_demo" ? "Controlled short-expiry devnet market" : "Controlled devnet market"}</p> : null}
      <h1 className="mt-2 text-4xl font-medium tracking-tight">{row.outcomeLabels.join(", ")}</h1>
      <p className="mt-4 max-w-xl text-base leading-7">You hold NO on every outcome. Exactly one outcome wins. That YES pays. The other NO positions pay you.</p>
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
      <section className="mt-8">
        <p className={`break-all font-mono text-4xl tracking-tight sm:text-5xl ${surplusTone(row.protectedSurplusMicro)}`}>{displayQuote ? signedMusdc(row.protectedSurplusMicro) ?? "Unavailable" : expired ? "Quote expired" : "Quote unavailable"}</p>
        <p className="mt-2 max-w-xl text-sm leading-6 text-muted">
          Protected surplus at {musdc(budget)} mUSDC. Optimistic surplus is <span className="text-ink">{displayQuote ? signedMusdc(row.optimisticSurplusMicro) ?? "Unavailable" : "Unavailable"}</span>.
        </p>
        {positive ? (
          <Link href={`/size/${row.groupAddress}?budget=${budget}`} className="mt-6 inline-block rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper">Choose the size</Link>
        ) : (
          <>
            {!expired ? <p className="mt-2 text-sm text-muted">{reasonLine(row)}</p> : null}
            <button type="button" onClick={refresh} className="mt-6 rounded-2xl border border-line px-4 py-3 text-sm">Refresh quote</button>
          </>
        )}
      </section>
      <div className="mt-6">
        <HundredLine prices={showLivePrices && row.yesPrices ? row.yesPrices.map(price => price * 100) : null} size="row" />
      </div>
      <details className="mt-10 text-sm text-muted">
        <summary className="cursor-pointer text-ink">Rules, history, and the rehearsal</summary>
        <dl className="mt-4 max-w-xl space-y-4">
          <div><dt className="text-ink">Normal resolution</dt><dd>{evidence?.normalResolution ?? "The resolution terms are not on this record."}</dd></div>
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
          {positive ? <Link href={`/review?group=${row.groupAddress}&budget=${budget}`} className="text-rule">Open the rehearsal</Link> : <Link href={`/size/${row.groupAddress}?budget=${budget}`} className="text-rule">Change the budget</Link>}
        </div>
      </details>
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
