"use client";

import Link from "next/link";
import { useState } from "react";
import type { MarketHistoryWindow, ScannerHistory } from "@paritypilot/domain";
import { HistoryChart } from "@/components/history-chart";
import { Shell } from "@/components/shell";
import { backendUrl } from "@/lib/backend";
import { niceTicks } from "@/lib/chart-axis";
import { useLoad } from "@/lib/load";
import { formatUtcDateTime } from "@/lib/time";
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
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  // Readings without a price stay in the series, so the hole they leave is still marked on the time axis.
  const gapPoints = history.series.map(point => point.yesPrices ? (point.yesPrices.reduce((total, price) => total + price, 0) - 1) * 100 : null);
  const known = gapPoints.filter((value): value is number => value !== null);
  const ticks = niceTicks(Math.min(known.some(value => value < 0) ? -1 : 0, ...known), Math.max(1, ...known), 4);
  const active = activeIndex === null ? null : history.series[activeIndex];
  const activeGap = activeIndex === null ? null : gapPoints[activeIndex] ?? null;
  const quality = history.summary.quality;
  const gaps = history.summary.gapCount;
  return (
    <section className="card panel" aria-labelledby="mt-quality-title">
      <div className="panel-head">
        <h3 id="mt-quality-title">Sum of the YES prices, against 100%</h3>
        <span className={`chip${gaps > 0 ? " warn" : " good"}`}>{gaps > 0 ? `${gaps} gap${gaps === 1 ? "" : "s"} in the record` : "No gap in this window"}</span>
      </div>
      {known.length > 0 ? <>
        <HistoryChart points={history.series} activeIndex={activeIndex} onActive={setActiveIndex} ticks={ticks} reference={0}
          format={value => value === 0 ? "100%" : `${value > 0 ? "+" : "−"}${Number(Math.abs(value).toFixed(2))} pts`}
          series={[{ name: "Gap", color: "var(--ink)", values: gapPoints }]}
          label={gaps > 0 ? "Recorded sum of the YES prices as a gap from 100%. The series breaks at each gap in the record." : "Recorded sum of the YES prices as a gap from 100%."} />
        <div className="mt-chart-note"><span>Times in UTC · last {window}</span><span>{active ? `${formatUtcDateTime(active.observedAtUnix)} · ${activeGap === null ? "no price" : `${activeGap >= 0 ? "+" : "−"}${Math.abs(activeGap).toFixed(1)} pts`}` : "Point at the chart to read a value"}</span></div>
      </> : null}
      {known.length === 0 ? <p className="mt-note" role="status">No prices were recorded in this window.</p> : null}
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
