"use client";

import { useState, type PointerEvent } from "react";
import { PRESET_BUDGETS_MICRO, signedDriftPpm, type MarketHistoryPoint, type Strategy } from "@paritypilot/domain";
import { outcomeClass, pricePoints } from "@/components/parity-bar";
import { backendUrl } from "@/lib/backend";
import { useLoad } from "@/lib/load";
import { signedUsdMicro, usdMicro, yesPercent } from "@/lib/money";
import { gapLabel, gapSizeLabel, shareLabel } from "@/lib/parity";
import { formatUtcDateTime, isoFromUnix } from "@/lib/time";
import { readScannerHistory } from "@/scanner/client";

const seriesColors = ["var(--o1)", "var(--o2)", "var(--o3)"] as const;
const chartWidth = 720;
// Break markers nearer than this (in chart units) merge into one band.
const BREAK_MERGE_PX = 8;
const chartHeight = 218;
const chartLeft = 44;
const chartRight = 704;
const chartTop = 14;
const chartBottom = 184;
// The gap chart always shows at least one point either side of 100%, so a quiet market does not look dramatic.
const MIN_GAP_SCALE_PPM = 10_000;

type RecordedQuote = NonNullable<MarketHistoryPoint["quote"]>;
type PlotPoint = {
  source: MarketHistoryPoint & { breakBefore: boolean };
  quote: RecordedQuote | undefined;
  x: number;
  prices: [number, number, number] | null;
  driftPpm: number | null;
  surplus: number | null;
};

export function MarketHistory({ group, budget, strategy = "no" }: { group: string; budget: bigint; strategy?: Strategy }) {
  const [selected, setSelected] = useState(() => PRESET_BUDGETS_MICRO.some(value => value === budget) ? budget : PRESET_BUDGETS_MICRO[1]!);
  const [side, setSide] = useState<Strategy>(strategy);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const configured = backendUrl();
  const history = useLoad(configured.ok ? `${group}:24h` : null, signal => {
    if (!configured.ok) throw new Error(configured.reason);
    return readScannerHistory({ backend: configured.origin, group, window: "24h", points: 240, signal });
  });
  const data = history.phase === "ready" ? history.data : null;
  // A market recorded for less than the window is drawn from its first recorded price, so the line fills the chart.
  const firstSeen = data?.series[0]?.observedAtUnix;
  const since = data ? Math.max(data.requestedSinceUnix, Math.min(firstSeen ?? data.requestedSinceUnix, data.asOfUnix - 60)) : 0;
  const shortened = data !== null && since > data.requestedSinceUnix;
  const span = data ? Math.max(1, data.asOfUnix - since) : 1;
  const rows: PlotPoint[] = data ? data.series.map(source => {
    const quotes = side === "no" ? [source.quote, ...(source.presetQuotes ?? [])] : source.yesQuotes ?? [];
    const quote = quotes.filter((item): item is RecordedQuote => item !== null && item !== undefined)
      .find(item => item.budgetMicro === selected.toString());
    const amount = quote?.protectedSurplusMicro;
    return {
      source,
      quote,
      x: chartLeft + Math.max(0, Math.min(1, (source.observedAtUnix - since) / span)) * (chartRight - chartLeft),
      prices: source.yesPrices,
      driftPpm: source.yesPrices ? signedDriftPpm(source.yesPrices) : null,
      surplus: amount !== null && amount !== undefined && /^-?\d+$/.test(amount) ? Number(BigInt(amount)) / 1_000_000 : null,
    };
  }) : [];
  const active = activeIndex === null ? rows.at(-1) : rows[Math.max(0, Math.min(rows.length - 1, activeIndex))];
  const pricePaths = [0, 1, 2].map(index => buildPath(rows, point => point.prices?.[index] ?? null, value => chartBottom - value * (chartBottom - chartTop)));
  const validSurpluses = rows.flatMap(row => row.surplus === null ? [] : [row.surplus]);
  const maxAbs = Math.max(0.01, ...validSurpluses.map(value => Math.abs(value)));
  const surplusY = (value: number) => chartTop + ((maxAbs - value) / (2 * maxAbs)) * (chartBottom - chartTop);
  const surplusPath = buildPath(rows, point => point.surplus, surplusY);
  // A quarter of headroom keeps a steady gap off the top edge of the chart.
  const gapScale = Math.max(MIN_GAP_SCALE_PPM, ...rows.flatMap(row => row.driftPpm === null ? [] : [Math.abs(row.driftPpm) * 1.25]));
  const gapY = (value: number) => chartTop + ((gapScale - value) / (2 * gapScale)) * (chartBottom - chartTop);
  const gapPath = buildPath(rows, point => point.driftPpm, gapY);
  const latestGap = [...rows].reverse().find(row => row.driftPpm !== null)?.driftPpm ?? null;
  const record = data?.summary.strategyBudgets.find(item => item.strategy === side && item.budgetMicro === selected.toString());
  const labels = data?.series[0]?.outcomeLabels ?? ["Outcome 1", "Outcome 2", "Outcome 3"];
  const minTime = since;
  const selectByPointer = (event: PointerEvent<SVGSVGElement>) => {
    if (!data || rows.length === 0) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const plotLeft = chartLeft / chartWidth;
    const plotWidth = (chartRight - chartLeft) / chartWidth;
    const ratio = Math.max(0, Math.min(1, ((event.clientX - bounds.left) / bounds.width - plotLeft) / plotWidth));
    const at = minTime + ratio * span;
    let nearest = 0;
    for (let i = 1; i < rows.length; i++) {
      if (Math.abs(rows[i]!.source.observedAtUnix - at) < Math.abs(rows[nearest]!.source.observedAtUnix - at)) nearest = i;
    }
    setActiveIndex(nearest);
  };
  // A break marks where the record was interrupted. Breaks closer together than a few pixels are drawn as one
  // band, so a long unrecorded stretch reads as a single quiet block instead of a stack of dashes.
  const breakRuns: Array<{ from: number; to: number }> = [];
  rows.forEach((point, index) => {
    if (!point.source.breakBefore || index === 0) return;
    const last = breakRuns.at(-1);
    if (last && point.x - last.to <= BREAK_MERGE_PX) last.to = point.x;
    else breakRuns.push({ from: point.x, to: point.x });
  });
  const breaks = (prefix: string) => breakRuns.map(run => run.to - run.from < 1
    ? <line key={`${prefix}-${run.from}`} x1={run.from} x2={run.from} y1={chartTop} y2={chartBottom} stroke="var(--faint)" strokeDasharray="3 5" opacity=".55" />
    : <rect key={`${prefix}-${run.from}`} x={run.from} y={chartTop} width={run.to - run.from} height={chartBottom - chartTop} fill="var(--sunk)" opacity=".7" />);
  const cursor = active ? <line x1={active.x} x2={active.x} y1={chartTop} y2={chartBottom} stroke="var(--ink)" opacity=".35" /> : null;

  if (history.phase === "loading" || history.phase === "idle") {
    return <section className="card panel" aria-busy="true"><div className="panel-head"><h3>Recorded history</h3></div><div className="skel" aria-hidden="true"><i style={{ height: 150 }} /><i /></div><p className="sr-only" role="status">Loading recorded market observations…</p></section>;
  }
  if (history.phase === "error" || !configured.ok || !data) {
    return <section className="card panel"><div className="panel-head"><h3>Recorded history</h3></div><p className="mt-note" role="status">Recorded history is unavailable right now. Live prices and the quote are shown separately.</p></section>;
  }
  if (rows.length === 0) {
    return <section className="card panel"><div className="panel-head"><h3>Recorded history</h3><span className="chip">Last 24 hours</span></div><p className="mt-note">No prices were recorded for this market in the last 24 hours.</p></section>;
  }

  return (
    <>
      <section className="card panel" aria-labelledby="mt-gap-title">
        <div className="panel-head"><h3 id="mt-gap-title">Gap from 100%</h3><span className="chip">{shortened ? "Since first recorded" : "Last 24 hours"} · {data.series.length} observations</span></div>
        <svg viewBox={`0 0 ${chartWidth} ${chartHeight}`} className="mt-chart" role="img" aria-label="Recorded sum of the three YES prices, as a gap from 100%, over the last 24 hours. The line stops where no price was recorded." onPointerMove={selectByPointer} onClick={selectByPointer}>
          <line x1={chartLeft} x2={chartRight} y1={gapY(0)} y2={gapY(0)} stroke="var(--faint)" strokeDasharray="4 5" />
          <text x="2" y={chartTop + 4} fill="var(--muted)" fontSize="10">+{(gapScale / 10_000).toFixed(1)}</text>
          <text x="2" y={gapY(0) + 4} fill="var(--muted)" fontSize="10">100%</text>
          <text x="2" y={chartBottom} fill="var(--muted)" fontSize="10">−{(gapScale / 10_000).toFixed(1)}</text>
          {gapPath ? <path d={gapPath} fill="none" stroke="var(--ink)" strokeWidth="2.4" strokeLinejoin="round" strokeLinecap="round" /> : null}
          {breaks("gap")}
          {cursor}
        </svg>
        <div className="chart-foot"><span>{shortened ? formatUtcDateTime(since) : "24 hours ago"}</span><span>Dashed line is 100%</span><span>Latest {gapLabel(latestGap)}</span></div>
        <div className="facts">
          <div><span>Average gap, 24h</span><b className="num">{gapSizeLabel(data.summary.quality.meanAbsoluteDriftPpm)}</b></div>
          <div><span>Widest, 24h</span><b className="num">{gapSizeLabel(data.summary.quality.maxAbsoluteDriftPpm)}</b></div>
          <div><span>Recorded {side.toUpperCase()} quotes at {usdMicro(selected)} that were profitable</span><b className="num">{record && record.quotedSamples > 0 ? shareLabel(record.positiveProtectedSamples / record.quotedSamples) : "—"}</b></div>
        </div>
        <p className="mt-fine">Only observed values are drawn. Where no price was recorded the line stops; it is never filled in.</p>
      </section>

      <section className="card panel" aria-labelledby="mt-history-title">
        <div className="panel-head mt-head-wrap">
          <h3 id="mt-history-title">Prices and minimum profit</h3>
          <div className="mt-controls">
            <span className="segctl" role="group" aria-label="Recorded basket side">
              {(["yes", "no"] as const).map(value => <button key={value} type="button" aria-pressed={side === value} onClick={() => { setSide(value); setActiveIndex(null); }}>{value.toUpperCase()}</button>)}
            </span>
            <span className="segctl" role="group" aria-label="Recorded basket amount">
              {PRESET_BUDGETS_MICRO.map(value => <button key={value.toString()} type="button" aria-pressed={value === selected} onClick={() => { setSelected(value); setActiveIndex(null); }}>{(usdMicro(value) ?? "").replace(/\.00$/, "")}</button>)}
            </span>
          </div>
        </div>
        {!PRESET_BUDGETS_MICRO.some(value => value === budget) ? <p className="mt-note">Your ticket uses {usdMicro(budget)}. Recorded basket estimates exist only for the amounts above; your amount is unchanged.</p> : null}
        <h4 className="mt-chart-title"><span>Outcome prices</span><span>YES price</span></h4>
        <svg viewBox={`0 0 ${chartWidth} ${chartHeight}`} className="mt-chart" role="img" aria-label="Recorded YES prices for the three outcomes. Lines stop at missing observations and identity changes." onPointerMove={selectByPointer} onClick={selectByPointer}>
          {[0, 0.5, 1].map(value => {
            const y = chartBottom - value * (chartBottom - chartTop);
            return <g key={value}><line x1={chartLeft} x2={chartRight} y1={y} y2={y} stroke="var(--line)" strokeWidth="1" /><text x="2" y={y + 4} fill="var(--muted)" fontSize="10">{Math.round(value * 100)}¢</text></g>;
          })}
          {pricePaths.map((path, index) => path ? <path key={index} d={path} fill="none" stroke={seriesColors[index]} strokeWidth="2.4" strokeLinejoin="round" strokeLinecap="round" /> : null)}
          {breaks("price")}
          {cursor}
        </svg>
        <div className="legend">{labels.map((label, index) => <span key={`${label}-${index}`} className={outcomeClass(index)}><i className="dot" />{label}</span>)}</div>

        <h4 className="mt-chart-title"><span>{side.toUpperCase()} basket minimum profit</span><span>{usdMicro(selected)} basket · Devnet</span></h4>
        <svg viewBox={`0 0 ${chartWidth} ${chartHeight}`} className="mt-chart" role="img" aria-label={`Recorded ${side.toUpperCase()} minimum profit for ${usdMicro(selected)} baskets. Gaps are not connected.`} onPointerMove={selectByPointer} onClick={selectByPointer}>
          <line x1={chartLeft} x2={chartRight} y1={surplusY(0)} y2={surplusY(0)} stroke="var(--faint)" strokeDasharray="4 5" />
          <line x1={chartLeft} x2={chartRight} y1={chartTop} y2={chartTop} stroke="var(--line)" strokeWidth="1" />
          <line x1={chartLeft} x2={chartRight} y1={chartBottom} y2={chartBottom} stroke="var(--line)" strokeWidth="1" />
          <text x="2" y={chartTop + 4} fill="var(--muted)" fontSize="10">{signedUsdMicro(Math.round(maxAbs * 1_000_000).toString())}</text>
          <text x="2" y={surplusY(0) + 4} fill="var(--muted)" fontSize="10">$0</text>
          <text x="2" y={chartBottom} fill="var(--muted)" fontSize="10">{signedUsdMicro((-Math.round(maxAbs * 1_000_000)).toString())}</text>
          {surplusPath ? <path d={surplusPath} fill="none" stroke="var(--surplus)" strokeWidth="2.6" strokeLinejoin="round" strokeLinecap="round" /> : null}
          {breaks("basket")}
          {cursor}
        </svg>
        <div className="mt-scrub"><span>Earlier</span><input type="range" min="0" max={rows.length - 1} value={activeIndex ?? rows.length - 1} aria-label="Choose a recorded observation to read" onChange={event => setActiveIndex(Number(event.target.value))} /><span>Latest</span></div>
        {active ? <dl className="mt-readout" role="status">
          <div><dt>Observed</dt><dd><time dateTime={isoFromUnix(active.source.observedAtUnix)}>{formatUtcDateTime(active.source.observedAtUnix)}</time></dd></div>
          {active.prices ? active.source.outcomeLabels.map((label, index) => <div key={`${label}-${index}`} className={outcomeClass(index)}>
            <dt><i className="dot" />{label} YES</dt><dd className="num" title={`${yesPercent(active.prices?.[index] ?? Number.NaN)}%`}>{pricePoints(active.prices?.[index] ?? null)}¢</dd>
          </div>) : <div><dt>Outcome prices</dt><dd>Unavailable</dd></div>}
          <div><dt>Gap from 100%</dt><dd className="num">{gapLabel(active.driftPpm)}</dd></div>
          <div><dt>{side.toUpperCase()} minimum profit</dt><dd className="num">{active.surplus === null ? "Unavailable" : signedUsdMicro(Math.round(active.surplus * 1_000_000).toString())}</dd></div>
        </dl> : null}
        <details className="mt-more">
          <summary>Recent recorded quotes</summary>
          <div className="mt-scroll">
            <table className="mt-table">
              <thead><tr><th scope="col">Observed</th><th scope="col">Outcome prices</th><th scope="col">Spend</th><th scope="col">Minimum payout</th><th scope="col">Minimum profit</th></tr></thead>
              <tbody>{[...rows].reverse().slice(0, 24).map(point => {
                const spend = point.quote?.spendMicro;
                const surplus = point.quote?.protectedSurplusMicro;
                const payout = spend && surplus && /^\d+$/.test(spend) && /^-?\d+$/.test(surplus) ? (BigInt(spend) + BigInt(surplus)).toString() : null;
                return <tr key={`${point.source.observedAtUnix}-${point.source.slot}`}>
                  <th scope="row"><time dateTime={isoFromUnix(point.source.observedAtUnix)}>{formatUtcDateTime(point.source.observedAtUnix)}</time>{point.source.breakBefore ? <span className="chip warn">Gap before</span> : null}</th>
                  <td>{point.prices ? point.prices.map(value => `${pricePoints(value)}¢`).join(" · ") : "Unavailable"}</td>
                  <td>{spend ? usdMicro(spend, true) : "Unavailable"}</td>
                  <td>{payout ? usdMicro(payout, true) : "Unavailable"}</td>
                  <td>{surplus ? signedUsdMicro(surplus, true) : "Unavailable"}</td>
                </tr>;
              })}</tbody>
            </table>
          </div>
          <p className="mt-fine">Minimum payout is shown only when spend and minimum profit were stored together for that observation. A recorded quote is evidence of an estimate at that time, not a current offer.</p>
        </details>
        <p className="mt-fine">Collected onchain observations. {data.summary.gapCount} gap{data.summary.gapCount === 1 ? "" : "s"} in the record{data.sampled ? " · sampled" : ""}{data.truncated ? " · history truncated" : ""}. Each observation keeps its original time and market identity.</p>
      </section>
    </>
  );
}

function buildPath(rows: PlotPoint[], value: (point: PlotPoint) => number | null, y: (value: number) => number): string {
  let path = "";
  let open = false;
  rows.forEach((point, index) => {
    const amount = value(point);
    if (amount === null || point.source.breakBefore) open = false;
    if (amount === null) return;
    path += `${open ? "L" : "M"}${point.x.toFixed(2)} ${y(amount).toFixed(2)} `;
    open = true;
    if (index === 0 && point.source.breakBefore) open = true;
  });
  return path.trim();
}
