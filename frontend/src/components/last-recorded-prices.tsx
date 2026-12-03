"use client";

import { useLoad } from "@/lib/load";
import { backendUrl } from "@/lib/backend";
import { yesPercent } from "@/lib/money";
import { readLastRecordedPrices } from "@/scanner/client";
import type { HistoricalClosePrices } from "@paritypilot/domain";

export function LastRecordedPrices({ group, closed = true, compact = false, initial }: { group: string; closed?: boolean; compact?: boolean; initial?: HistoricalClosePrices }) {
  const configured = backendUrl();
  const prices = useLoad(initial ? null : configured.ok ? group : null, signal => {
    if (!configured.ok) throw new Error(configured.reason);
    return readLastRecordedPrices({ backend: configured.origin, group, signal });
  });
  const record = initial?.price ?? (prices.phase === "ready" ? prices.data.price : null);
  const loaded = initial !== undefined || prices.phase === "ready";
  return <section className={`${compact ? "mt-4 border-t border-line pt-4" : "mt-6 rounded-2xl border border-line p-5"}`}>
    {!loaded && (prices.phase === "loading" || prices.phase === "idle") ? <p role="status" className="text-sm text-muted">Loading recorded prices…</p> : null}
    {prices.phase === "error" ? <p className="text-sm text-muted">Historical prices could not be loaded.</p> : null}
    {prices.phase === "ready" && record ? <>
      <div className="flex flex-wrap items-baseline justify-between gap-2"><p className="text-xs uppercase tracking-wide text-muted">{closed ? "Last recorded prices before trading closed" : "Last recorded outcome prices"}</p><time className="text-xs text-muted" dateTime={new Date(record.observedAtUnix * 1000).toISOString()}>{new Date(record.observedAtUnix * 1000).toLocaleString()}</time></div>
      <dl className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
        {record.outcomeLabels.map((label,index) => <div key={`${label}-${index}`} className="rounded-lg border border-line/70 px-3 py-2"><dt className="truncate text-xs text-muted">{label}</dt><dd className="mt-1 font-mono text-lg">{yesPercent(record.yesPrices[index] ?? Number.NaN) ?? "—"}<span className="ml-1 text-xs text-muted">% YES</span></dd></div>)}
      </dl>
    </> : null}
    {loaded && !record ? <p className="text-sm text-muted">No recorded prices are available for this market.</p> : null}
  </section>;
}
