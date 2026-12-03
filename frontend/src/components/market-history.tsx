"use client";

import { useState } from "react";
import { PRESET_BUDGETS_MICRO } from "@paritypilot/domain";
import { backendUrl } from "@/lib/backend";
import { useLoad } from "@/lib/load";
import { musdc, signedMusdc } from "@/lib/money";
import { readScannerHistory } from "@/scanner/client";

export function MarketHistory({ group, budget }: { group: string; budget: bigint }) {
  const [selected, setSelected] = useState(() => PRESET_BUDGETS_MICRO.some(value => value === budget) ? budget : PRESET_BUDGETS_MICRO[1]!);
  const configured = backendUrl();
  const history = useLoad(configured.ok ? `${group}:24h` : null, signal => {
    if (!configured.ok) throw new Error(configured.reason);
    return readScannerHistory({ backend: configured.origin, group, window: "24h", points: 240, signal });
  });
  const data = history.phase === "ready" ? history.data : null;
  const points = data?.series.flatMap(point => {
    const quote = [point.quote, ...(point.presetQuotes ?? [])].find(item => item?.budgetMicro === selected.toString());
    return quote?.protectedSurplusMicro !== null && quote?.protectedSurplusMicro !== undefined && /^-?\d+$/.test(quote.protectedSurplusMicro)
      ? [{ at: point.observedAtUnix, amount: quote.protectedSurplusMicro, eligible: quote.eligible, slot: point.slot }] : [];
  }) ?? [];
  const maximum = points.reduce((value, point) => {
    const amount = BigInt(point.amount);
    const absolute = amount < 0n ? -amount : amount;
    return absolute > value ? absolute : value;
  }, 1n);
  const summary = data?.summary.strategyBudgets?.find(item => item.strategy === "no" && item.budgetMicro === selected.toString());
  const span = data ? Math.max(1, data.asOfUnix - data.requestedSinceUnix) : 1;
  return <section className="mt-8 rounded-2xl border border-line p-5">
    <div className="flex flex-wrap items-start justify-between gap-4"><div><h2 className="text-lg font-medium">Protected surplus history</h2><p className="mt-1 text-sm text-muted">Recorded NO estimates over the last 24 hours.</p></div><div className="flex gap-2" role="group" aria-label="Historical budget">{PRESET_BUDGETS_MICRO.map(value => <button key={value.toString()} type="button" aria-pressed={value === selected} onClick={() => setSelected(value)} className="rounded-lg border border-line px-3 py-1.5 text-sm aria-pressed:border-rule aria-pressed:text-rule">{value / 1_000_000n} mUSDC</button>)}</div></div>
    {!PRESET_BUDGETS_MICRO.some(value => value === budget) ? <p className="mt-3 text-xs text-muted">History uses a recorded preset. Your trade budget remains {musdc(budget)} mUSDC.</p> : null}
    {history.phase === "loading" ? <p className="mt-4 text-sm text-muted">Loading observations.</p> : null}
    {history.phase === "error" || !configured.ok ? <p className="mt-4 text-sm text-held">History is unavailable.</p> : null}
    {data && points.length === 0 ? <p className="mt-5 text-sm text-muted">No recorded quotes for this budget in the displayed observations.</p> : null}
    {data && points.length > 0 ? <><div className="mt-5 flex gap-3"><div className="flex h-36 shrink-0 flex-col justify-between font-mono text-[10px] text-muted"><span>+{musdc(maximum)}</span><span>0</span><span>−{musdc(maximum)}</span></div><svg viewBox="0 0 600 150" className="h-36 min-w-0 flex-1" role="img" aria-label={`${points.length} recorded protected surplus estimates. Exact values are listed below.`}><line x1="10" x2="590" y1="75" y2="75" stroke="var(--line)" />{points.map(point => <circle key={`${point.at}-${point.slot}`} cx={10 + Math.max(0, Math.min(1, (point.at - data.requestedSinceUnix) / span)) * 580} cy={75 - Number(BigInt(point.amount) * 6000n / maximum) / 100} r="2.5" fill={point.eligible ? "var(--rule)" : "var(--muted)"} />)}</svg></div><p className="mt-1 text-xs text-muted">Protected surplus · mUSDC</p><div className="mt-2 flex justify-between text-xs text-muted"><time dateTime={new Date(data.requestedSinceUnix * 1000).toISOString()}>{new Date(data.requestedSinceUnix * 1000).toLocaleString()}</time><time dateTime={new Date(data.asOfUnix * 1000).toISOString()}>{new Date(data.asOfUnix * 1000).toLocaleString()}</time></div><details className="mt-4 text-sm"><summary className="cursor-pointer text-rule">View recorded values</summary><div className="mt-3 max-h-64 overflow-auto"><table className="w-full text-left"><thead><tr className="text-muted"><th className="pb-2 font-normal">Observed</th><th className="pb-2 font-normal">Protected surplus</th><th className="pb-2 font-normal">Status</th></tr></thead><tbody>{points.map(point => <tr key={`${point.at}-${point.slot}`} className="border-t border-line"><td className="py-2">{new Date(point.at * 1000).toLocaleString()}</td><td className="font-mono">{signedMusdc(point.amount)} mUSDC</td><td>{point.eligible ? "Qualifying" : "Not qualifying"}</td></tr>)}</tbody></table></div></details></> : null}
    {data ? <p className="mt-4 text-xs leading-5 text-muted">{summary ? `${summary.quotedSamples} quoted samples · ${summary.quoteEligibleSamples} qualifying samples · ${summary.positiveWindows} positive windows · ${summary.sampledPositiveSeconds} sampled positive seconds.` : "Summary unavailable for this budget."} {data.summary.gapCount} observation gaps{data.sampled ? " · chart sampled" : ""}{data.truncated ? " · history truncated" : ""}. Points are individual estimates and do not imply continuous availability.</p> : null}
  </section>;
}
