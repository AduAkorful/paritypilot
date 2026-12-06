"use client";

import { useEffect, useRef, useState, type PointerEvent } from "react";
import { PRESET_BUDGETS_MICRO, signedDriftPpm, type MarketHistoryPoint, type Strategy } from "@paritypilot/domain";
import { pricePoints } from "@/components/parity-bar";
import { backendUrl } from "@/lib/backend";
import { niceTicks, valueRuns, type RecordedTime } from "@/lib/chart-axis";
import { useLoad } from "@/lib/load";
import { signedUsdMicro, usdMicro } from "@/lib/money";
import { gapLabel, gapSizeLabel, shareLabel } from "@/lib/parity";
import { formatUtcClock, formatUtcDateTime, formatUtcDay, isoFromUnix } from "@/lib/time";
import { readScannerHistory } from "@/scanner/client";

// The chart always shows at least one point above 100%, so a quiet market does not look dramatic.
const MIN_GAP_SCALE_POINTS = 1;
const TREND_HEIGHT = 136;
const TREND_PAD = { top: 12, right: 10, bottom: 24, left: 56 };

type RecordedQuote = NonNullable<MarketHistoryPoint["quote"]>;
type PlotPoint = {
  source: MarketHistoryPoint & { breakBefore: boolean };
  quote: RecordedQuote | undefined;
  prices: number[] | null;
  driftPpm: number | null;
};

/**
 * The gap from 100% on a true time axis. Recorded stretches are solid; time with no record is bridged by a
 * dotted line, so the shape reads at a glance and a hole is never mistaken for a reading.
 */
function GapTrend({ points, values, activeIndex, onActive, label }: {
  points: readonly RecordedTime[];
  values: ReadonlyArray<number | null>;
  activeIndex: number | null;
  onActive: (index: number | null) => void;
  label: string;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(720);
  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const measure = () => setWidth(Math.max(260, Math.round(element.clientWidth)));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const known = values.filter((value): value is number => value !== null);
  const ticks = niceTicks(Math.min(0, ...known), Math.max(MIN_GAP_SCALE_POINTS, ...known), 3);
  const low = ticks[0] ?? 0, high = ticks.at(-1) ?? 1;
  const left = TREND_PAD.left, right = width - TREND_PAD.right, top = TREND_PAD.top, bottom = TREND_HEIGHT - TREND_PAD.bottom;
  const from = points[0]?.observedAtUnix ?? 0, to = points.at(-1)?.observedAtUnix ?? from;
  const x = (index: number) => to === from ? right : left + ((points[index]!.observedAtUnix - from) / (to - from)) * (right - left);
  const y = (value: number) => bottom - ((value - low) / (high - low || 1)) * (bottom - top);
  const at = (index: number) => `${x(index).toFixed(1)} ${y(values[index]!).toFixed(1)}`;
  const runs = valueRuns(values, points);
  const drawn = runs.flat();
  const tickLabel = (value: number) => value === 0 ? "100%" : `${value > 0 ? "+" : "−"}${Number(Math.abs(value).toFixed(1))} pts`;
  const choose = (event: PointerEvent<SVGSVGElement>) => {
    if (drawn.length === 0) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const pointer = ((event.clientX - bounds.left) / bounds.width) * width;
    onActive(drawn.reduce((nearest, index) => Math.abs(x(index) - pointer) < Math.abs(x(nearest) - pointer) ? index : nearest, drawn[0]!));
  };
  const shown = activeIndex !== null && values[activeIndex] !== null && values[activeIndex] !== undefined ? activeIndex : drawn.at(-1);

  return (
    <div ref={frame} className="gt">
      <svg viewBox={`0 0 ${width} ${TREND_HEIGHT}`} width={width} height={TREND_HEIGHT} role="img" aria-label={label}
        onPointerMove={choose} onPointerDown={choose} onPointerLeave={event => { if (event.pointerType === "mouse") onActive(null); }}>
        {ticks.map(value => <g key={value}>
          <line x1={left} x2={right} y1={y(value)} y2={y(value)} className={value === 0 ? "gt-ref" : "gt-grid"} />
          <text x={left - 10} y={y(value) + 4} textAnchor="end" className={value === 0 ? "gt-label gt-label-ref" : "gt-label"}>{tickLabel(value)}</text>
        </g>)}
        {drawn.length > 1 ? <path className="gt-area" d={`M${x(drawn[0]!).toFixed(1)} ${y(0).toFixed(1)} L${drawn.map(at).join(" L")} L${x(drawn.at(-1)!).toFixed(1)} ${y(0).toFixed(1)} Z`} /> : null}
        {runs.slice(1).map((run, index) => <path key={`bridge-${run[0]}`} className="gt-bridge" d={`M${at(runs[index]!.at(-1)!)} L${at(run[0]!)}`} />)}
        {runs.map(run => run.length === 1
          ? <circle key={run[0]} className="gt-point" cx={x(run[0]!)} cy={y(values[run[0]!]!)} r="1.6" />
          : <path key={run[0]} className="gt-line" d={`M${run.map(at).join(" L")}`} />)}
        {points.length > 0 ? <>
          <text x={left} y={TREND_HEIGHT - 5} textAnchor="start" className="gt-label">{formatUtcDay(from)}, {formatUtcClock(from)}</text>
          <text x={right} y={TREND_HEIGHT - 5} textAnchor="end" className="gt-label">{formatUtcDay(to) === formatUtcDay(from) ? "" : `${formatUtcDay(to)}, `}{formatUtcClock(to)} UTC</text>
        </> : null}
        {shown !== undefined ? <g pointerEvents="none">
          {activeIndex !== null ? <line x1={x(shown)} x2={x(shown)} y1={top - 4} y2={bottom} className="gt-cursor" /> : null}
          <circle cx={x(shown)} cy={y(values[shown]!)} r="4" className="gt-dot" />
        </g> : null}
      </svg>
    </div>
  );
}

export function MarketHistory({ group, budget, strategy = "no" }: { group: string; budget: bigint; strategy?: Strategy }) {
  // Basket estimates were recorded only for the preset amounts, so any other amount reads the middle preset.
  const selected = PRESET_BUDGETS_MICRO.some(value => value === budget) ? budget : PRESET_BUDGETS_MICRO[1]!;
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const configured = backendUrl();
  const history = useLoad(configured.ok ? `${group}:24h` : null, signal => {
    if (!configured.ok) throw new Error(configured.reason);
    return readScannerHistory({ backend: configured.origin, group, window: "24h", points: 240, signal });
  });
  const data = history.phase === "ready" ? history.data : null;
  const rows: PlotPoint[] = data ? data.series.map(source => {
    const quotes = strategy === "no" ? [source.quote, ...(source.presetQuotes ?? [])] : source.yesQuotes ?? [];
    return {
      source,
      quote: quotes.filter((item): item is RecordedQuote => item !== null && item !== undefined).find(item => item.budgetMicro === selected.toString()),
      prices: source.yesPrices,
      driftPpm: source.yesPrices ? signedDriftPpm(source.yesPrices) : null,
    };
  }) : [];
  const gapPoints = rows.map(row => row.driftPpm === null ? null : row.driftPpm / 10_000);
  const latest = [...rows].reverse().find(row => row.driftPpm !== null);
  const active = activeIndex === null ? latest : rows[activeIndex] ?? latest;
  const record = data?.summary.strategyBudgets.find(item => item.strategy === strategy && item.budgetMicro === selected.toString());
  const side = strategy.toUpperCase();
  if (history.phase === "loading" || history.phase === "idle") {
    return <section className="card panel" aria-busy="true"><div className="panel-head"><h3>Last 24 hours</h3></div><div className="skel" aria-hidden="true"><i style={{ height: TREND_HEIGHT }} /><i /></div><p className="sr-only" role="status">Loading recorded market observations…</p></section>;
  }
  if (history.phase === "error" || !configured.ok || !data) {
    return <section className="card panel"><div className="panel-head"><h3>Last 24 hours</h3></div><p className="mt-note" role="status">Recorded history is unavailable right now. Live prices and the quote are shown separately.</p></section>;
  }
  if (rows.length === 0) {
    return <section className="card panel"><div className="panel-head"><h3>Last 24 hours</h3></div><p className="mt-note">No prices were recorded for this market in the last 24 hours.</p></section>;
  }

  return (
    <section className="card panel" aria-labelledby="mt-gap-title">
      <div className="panel-head mt-head-wrap">
        <h3 id="mt-gap-title">Gap from 100%, last 24 hours</h3>
        <span className="gt-read" role="status">{active ? <>{activeIndex === null ? "Latest" : <time dateTime={isoFromUnix(active.source.observedAtUnix)}>{formatUtcDateTime(active.source.observedAtUnix)}</time>} <b className="num">{gapLabel(active.driftPpm)}</b></> : null}</span>
      </div>
      <GapTrend points={rows.map(row => row.source)} values={gapPoints} activeIndex={activeIndex} onActive={setActiveIndex}
        label="Recorded sum of the YES prices over the last 24 hours, as a gap from 100%. Dotted stretches had no recorded price." />
      <div className="facts">
        <div><span>Average gap</span><b className="num">{gapSizeLabel(data.summary.quality.meanAbsoluteDriftPpm)}</b></div>
        <div><span>Widest gap</span><b className="num">{gapSizeLabel(data.summary.quality.maxAbsoluteDriftPpm)}</b></div>
        <div><span>{side} basket at {usdMicro(selected)} was profitable</span><b className="num">{record && record.quotedSamples > 0 ? `${shareLabel(record.positiveProtectedSamples / record.quotedSamples)} of readings` : "—"}</b></div>
      </div>
      <details className="mt-more">
        <summary>Recorded prices and quotes</summary>
        <div className="mt-scroll">
          <table className="mt-table">
            <thead><tr><th scope="col">Observed</th><th scope="col">Outcome prices</th><th scope="col">Spend</th><th scope="col">Minimum payout</th><th scope="col">Minimum profit</th></tr></thead>
            <tbody>{[...rows].reverse().slice(0, 24).map(point => {
              const spend = point.quote?.spendMicro;
              const surplus = point.quote?.protectedSurplusMicro;
              const payout = spend && surplus && /^\d+$/.test(spend) && /^-?\d+$/.test(surplus) ? (BigInt(spend) + BigInt(surplus)).toString() : null;
              return <tr key={`${point.source.observedAtUnix}-${point.source.slot}`}>
                <th scope="row"><time dateTime={isoFromUnix(point.source.observedAtUnix)}>{formatUtcDateTime(point.source.observedAtUnix)}</time></th>
                <td>{point.prices ? point.prices.map(value => `${pricePoints(value)}¢`).join(" · ") : "Unavailable"}</td>
                <td>{spend ? usdMicro(spend, true) : "Unavailable"}</td>
                <td>{payout ? usdMicro(payout, true) : "Unavailable"}</td>
                <td>{surplus ? signedUsdMicro(surplus, true) : "Unavailable"}</td>
              </tr>;
            })}</tbody>
          </table>
        </div>
        <p className="mt-fine">The latest 24 readings, with the {side} basket estimate at {usdMicro(selected)} where one was stored. A recorded quote is an estimate at that time, not a current offer.</p>
      </details>
      <p className="mt-fine">{data.series.length} recorded readings. Dotted stretches had no recorded price.</p>
    </section>
  );
}
