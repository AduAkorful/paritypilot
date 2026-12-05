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
    <Shell current="Market">
      <Link href={market.phase === "ready" ? `/market/${group}` : "/scanner"} className="crumb">← {market.phase === "ready" ? "Back to the market" : "Markets"}</Link>
      <div className="mk-head mt-quality-head">
        <div>
          <h1 className="title">Where the price record breaks</h1>
          <p className="sub"><span>Recorded observations for {name}. A current quote never fills a hole in the record.</span></p>
        </div>
        <span className="segctl" role="group" aria-label="History window">
          {(["24h", "7d", "30d"] as const).map((item) => (
            <button key={item} type="button" aria-pressed={window === item} onClick={() => setWindow(item)}>{item}</button>
          ))}
        </span>
      </div>
      {!configured.ok ? <div className="card empty" role="status"><h3>History is not available</h3><p>{configured.reason}</p><Link href="/scanner" className="btn btn-primary">Back to markets</Link></div> : null}
      {history.phase === "loading" ? <section className="card panel" aria-busy="true"><div className="skel" aria-hidden="true"><i style={{ height: 150 }} /><i /><i /></div><p className="sr-only" role="status">Reading recorded observations.</p></section> : null}
      {history.phase === "error" ? <div className="banner warn mt-banner" role="status"><b>History could not be read</b><span>{history.message}</span></div> : null}
      {history.phase === "ready" ? <Series history={history.data} window={window} /> : null}
    </Shell>
  );
}

function Series({ history, window }: { history: ScannerHistory; window: MarketHistoryWindow }) {
  const width = 720;
  const height = 200;
  const points = history.series.flatMap(point => point.yesPrices
    ? [{ ...point, drift: point.yesPrices.reduce((total, price) => total + price, 0) - 1 }]
    : []);
  const timeSpan = Math.max(1, history.asOfUnix - history.requestedSinceUnix);
  const magnitude = Math.max(0.01, ...points.map(point => Math.abs(point.drift)));
  const path = points.map((point, index) => {
    const x = 8 + (point.observedAtUnix - history.requestedSinceUnix) / timeSpan * (width - 16);
    const y = height / 2 - point.drift / magnitude * (height / 2 - 12);
    return `${index === 0 || point.breakBefore ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`;
  }).join(" ");
  const quality = history.summary.quality;
  const gaps = history.summary.gapCount;
  return (
    <section className="card panel" aria-labelledby="mt-quality-title">
      <div className="panel-head">
        <h3 id="mt-quality-title">Sum of the YES prices, against 100%</h3>
        <span className={`chip${gaps > 0 ? " warn" : " good"}`}>{gaps > 0 ? `${gaps} gap${gaps === 1 ? "" : "s"} in the record` : "No gap in this window"}</span>
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} className="mt-chart" role="img" aria-label={points.length === 0 ? "No priced observations in this window" : gaps > 0 ? "A series that breaks at each gap in the record" : "Recorded YES price sums"}>
        <line x1="8" x2={width - 8} y1={height / 2} y2={height / 2} stroke="var(--faint)" strokeDasharray="4 5" />
        {path ? <path d={path} fill="none" stroke="var(--rule)" strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round" /> : null}
      </svg>
      <div className="chart-foot"><span>{window} ago</span><span>Dashed line is 100% · scale ±{(magnitude * 100).toFixed(1)} points</span><span>Now</span></div>
      {points.length === 0 ? <p className="mt-note" role="status">No prices were recorded in this window.</p> : null}
      {history.truncated || history.sampled ? <p className="mt-note">{history.truncated ? "This window is longer than the stored record, so it is cut short. " : ""}{history.sampled ? "The line is drawn from a sample of the observations; every gap is still marked." : ""}</p> : null}
      <div className="facts mt-facts-four">
        <div><span>Observations within 1 point of 100%</span><b className="num">{quality.pricedSamples === 0 ? "Unknown" : quality.withinOnePercent}</b></div>
        <div><span>Within 5 points</span><b className="num">{quality.pricedSamples === 0 ? "Unknown" : quality.withinFivePercent}</b></div>
        <div><span>Back-to-back observations compared</span><b className="num">{quality.comparablePairs}</b></div>
        <div><span>Missing prices</span><b className="num">Left out</b></div>
      </div>
      <p className="mt-fine">Counts are numbers of recorded observations. Missing prices are excluded from every figure, never estimated.</p>
    </section>
  );
}
