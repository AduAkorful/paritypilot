"use client";

import Link from "next/link";
import { useState } from "react";
import type { MarketHistoryWindow, ScannerHistory } from "@paritypilot/domain";
import { Shell } from "@/components/shell";
import { backendUrl } from "@/lib/backend";
import { useLoad } from "@/lib/load";
import { readScannerHistory, readScannerMarket } from "@/scanner/client";

export function QualityView({ group }: { group: string }) {
  const [window, setWindow] = useState<MarketHistoryWindow>("24h");
  const configured = backendUrl();
  const market = useLoad(configured.ok ? `${group}:name` : null, (signal) => {
    if (!configured.ok) return Promise.reject(new Error(configured.reason));
    return readScannerMarket({ backend: configured.origin, group, signal });
  });
  const history = useLoad(configured.ok ? `${group}:${window}` : null, (signal) => {
    if (!configured.ok) return Promise.reject(new Error(configured.reason));
    return readScannerHistory({ backend: configured.origin, group, window, signal });
  });
  const name = market.phase === "ready" ? market.data.name : "This market";
  return (
    <Shell current="Market" step="market" group={market.phase === "ready" ? { address: group, name: market.data.name } : null}>
      <h1 className="text-4xl font-medium tracking-tight">Where the price series breaks</h1>
      <p className="mt-2 max-w-xl text-sm text-muted">Collected observations for {name}. The current quote does not fill a hole.</p>
      <div className="mt-4 flex flex-wrap gap-2" role="group" aria-label="History window">
        {(["24h", "7d", "30d"] as const).map((item) => (
          <button key={item} type="button" aria-pressed={window === item} onClick={() => setWindow(item)} className={`rounded-full border px-3 py-1.5 text-sm ${window === item ? "border-rule text-ink" : "border-line text-muted"}`}>{item}</button>
        ))}
      </div>
      {!configured.ok ? <p className="mt-4 text-sm text-muted">{configured.reason}</p> : null}
      {history.phase === "loading" ? <p className="mt-4 text-sm text-muted">Reading collected observations.</p> : null}
      {history.phase === "error" ? <p className="mt-4 text-sm text-held">{history.message}</p> : null}
      {history.phase === "ready" ? <Series history={history.data} /> : null}
      <Link href={market.phase === "ready" ? `/market/${group}` : "/scanner"} className="mt-6 inline-block text-sm text-rule">Back to the market</Link>
    </Shell>
  );
}

function Series({ history }: { history: ScannerHistory }) {
  const width = 240;
  const height = 80;
  const points = history.series.flatMap(point => point.yesPrices
    ? [{ ...point, drift: point.yesPrices.reduce((total, price) => total + price, 0) - 1 }]
    : []);
  const timeSpan = Math.max(1, history.asOfUnix - history.requestedSinceUnix);
  const magnitude = Math.max(0.01, ...points.map(point => Math.abs(point.drift)));
  const path = points.map((point, index) => {
    const x = 8 + (point.observedAtUnix - history.requestedSinceUnix) / timeSpan * (width - 16);
    const y = height / 2 - point.drift / magnitude * (height / 2 - 8);
    return `${index === 0 || point.breakBefore ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`;
  }).join(" ");
  const quality = history.summary.quality;
  return (
    <>
      <svg viewBox={`0 0 ${width} ${height}`} className="mt-6 h-32 w-full max-w-xl" role="img" aria-label={points.length === 0 ? "No priced observations in this window" : history.summary.gapCount > 0 ? "A series that breaks at a gap" : "Collected YES price sums"}>
        <line x1="8" x2={width - 8} y1={height / 2} y2={height / 2} stroke="var(--line)" />
        {path ? <path d={path} fill="none" stroke="var(--rule)" strokeWidth="2" /> : null}
      </svg>
      <p className="mt-2 text-sm text-muted">YES price sum relative to 100%, on a ±{(magnitude * 100).toFixed(1)} percentage-point scale.</p>
      <p className="mt-3 text-sm text-held">{history.summary.gapCount > 0 ? `Gap · ${history.summary.gapCount}` : "No gap in this window"}{history.truncated ? " · truncated" : ""}{history.sampled ? " · sampled" : ""}</p>
      <dl className="mt-5 max-w-xl space-y-2 text-sm">
        <div className="flex justify-between gap-4"><dt className="text-muted">Within 1 point</dt><dd>{quality.pricedSamples === 0 ? "Unknown" : quality.withinOnePercent}</dd></div>
        <div className="flex justify-between gap-4"><dt className="text-muted">Within 5 points</dt><dd>{quality.pricedSamples === 0 ? "Unknown" : quality.withinFivePercent}</dd></div>
        <div className="flex justify-between gap-4"><dt className="text-muted">Comparable pairs</dt><dd>{quality.comparablePairs}</dd></div>
        <div className="flex justify-between gap-4"><dt className="text-muted">Missing prices</dt><dd>Excluded</dd></div>
      </dl>
    </>
  );
}
