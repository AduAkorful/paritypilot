"use client";

import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { compressedTimeAxis, durationLabel, valueRuns, type RecordedTime } from "@/lib/chart-axis";
import { formatUtcClock, formatUtcDay } from "@/lib/time";

export type ChartSeries = { name: string; color: string; values: ReadonlyArray<number | null>; area?: boolean };

const HEIGHT = 208;
const PAD = { top: 22, right: 12, bottom: 28, left: 58 };
/** A hole in the record shorter than this is cut out without a label; the broken baseline still shows it. */
const LABELLED_CUT_SECONDS = 3600;
// Half a not-recorded label plus half a clock label, so the two never touch.
const LABEL_CLEARANCE = 96;
const CUT_LABEL_HALF = 58;

/**
 * One recorded-history chart. Every chart on the page is given the same readings, so their time axes
 * line up and one chosen reading is marked on all of them.
 */
export function HistoryChart({ points, series, ticks, format, reference, activeIndex, onActive, label }: {
  points: readonly RecordedTime[];
  series: readonly ChartSeries[];
  /** Gridline values, lowest first. The first and last are the edges of the plot. */
  ticks: readonly number[];
  format: (value: number) => string;
  /** A value every reading is compared with, such as 100% or $0. */
  reference?: number;
  activeIndex: number | null;
  onActive: (index: number | null) => void;
  label: string;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(720);
  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const measure = () => setWidth(Math.max(280, Math.round(element.clientWidth)));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const left = PAD.left;
  const right = width - PAD.right;
  const top = PAD.top;
  const bottom = HEIGHT - PAD.bottom;
  const axis = useMemo(() => compressedTimeAxis(points, left, right), [points, left, right]);
  const low = ticks[0] ?? 0;
  const high = ticks.at(-1) ?? 1;
  const y = (value: number) => bottom - ((value - low) / (high - low || 1)) * (bottom - top);
  const base = y(reference !== undefined ? reference : low);

  const choose = (event: PointerEvent<SVGSVGElement>) => {
    if (axis.xs.length === 0) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const at = ((event.clientX - bounds.left) / bounds.width) * width;
    let nearest = 0;
    for (let i = 1; i < axis.xs.length; i++) if (Math.abs(axis.xs[i]! - at) < Math.abs(axis.xs[nearest]! - at)) nearest = i;
    onActive(nearest);
  };

  const clamp = (x: number, half: number) => Math.max(left + half, Math.min(right - half, x));
  // Long holes are named on the axis. Where two would collide the longer one is kept, and clock times give way to both.
  const cutLabels = axis.cuts.filter(cut => cut.seconds >= LABELLED_CUT_SECONDS).sort((a, b) => b.seconds - a.seconds)
    .reduce<typeof axis.cuts>((kept, cut) => kept.some(other => Math.abs(other.x - cut.x) < CUT_LABEL_HALF * 2 + 10) ? kept : [...kept, cut], []);
  const timeLabels = axis.ticks.filter(tick => !cutLabels.some(cut => Math.abs(clamp(cut.x, CUT_LABEL_HALF) - tick.x) < LABEL_CLEARANCE));
  const shown = activeIndex === null ? points.length - 1 : Math.max(0, Math.min(points.length - 1, activeIndex));
  const shownX = axis.xs[shown];

  return (
    <div ref={frame} className="hc">
      <svg viewBox={`0 0 ${width} ${HEIGHT}`} width={width} height={HEIGHT} role="img" aria-label={label}
        onPointerMove={choose} onPointerDown={choose} onPointerLeave={event => { if (event.pointerType === "mouse") onActive(null); }}>
        {ticks.map(value => <g key={value}>
          <line x1={left} x2={right} y1={y(value)} y2={y(value)} className={value === reference ? "hc-ref" : "hc-grid"} />
          <text x={left - 10} y={y(value) + 4} textAnchor="end" className={value === reference ? "hc-label hc-label-ref" : "hc-label"}>{format(value)}</text>
        </g>)}

        {series.map(line => valueRuns(line.values, points).map(run => {
          const at = run.map(index => `${axis.xs[index]!.toFixed(1)} ${y(line.values[index]!).toFixed(1)}`);
          if (run.length === 1) return <circle key={`${line.name}-${run[0]}`} cx={axis.xs[run[0]!]} cy={y(line.values[run[0]!]!)} r="2.2" fill={line.color} />;
          return <g key={`${line.name}-${run[0]}`}>
            {line.area ? <path d={`M${axis.xs[run[0]!]!.toFixed(1)} ${base.toFixed(1)} L${at.join(" L")} L${axis.xs[run.at(-1)!]!.toFixed(1)} ${base.toFixed(1)} Z`} fill={line.color} opacity=".1" /> : null}
            <path d={`M${at.join(" L")}`} fill="none" stroke={line.color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
          </g>;
        }))}

        {/* The baseline is solid only under recorded time, so every hole in the record shows as a break in it. */}
        {axis.stretches.map(stretch => <line key={stretch.first} x1={stretch.x0} x2={stretch.x1} y1={bottom + 5} y2={bottom + 5} className="hc-base" />)}
        {timeLabels.map((tick, index) => {
          const day = index === 0 || formatUtcDay(tick.unix) !== formatUtcDay(timeLabels[index - 1]!.unix);
          return <text key={tick.unix} x={clamp(tick.x, day ? 34 : 16)} y={HEIGHT - 6} textAnchor="middle" className="hc-label">{day ? `${formatUtcDay(tick.unix)}, ` : ""}{formatUtcClock(tick.unix)}</text>;
        })}
        {cutLabels.map(cut => <g key={cut.x}>
          <path d={`M${cut.x - 4} ${bottom + 9} l3 -8 M${cut.x + 1} ${bottom + 9} l3 -8`} className="hc-cut" />
          <text x={clamp(cut.x, CUT_LABEL_HALF)} y={HEIGHT - 6} textAnchor="middle" className="hc-label hc-label-cut">{durationLabel(cut.seconds)} not recorded</text>
        </g>)}

        {shownX !== undefined ? <g pointerEvents="none">
          {activeIndex !== null ? <>
            <line x1={shownX} x2={shownX} y1={top - 4} y2={bottom + 5} className="hc-cursor" />
            <text x={clamp(shownX, 20)} y={top - 9} textAnchor="middle" className="hc-label hc-label-on">{formatUtcClock(points[shown]!.observedAtUnix)}</text>
          </> : null}
          {series.map(line => line.values[shown] === null || line.values[shown] === undefined ? null
            : <circle key={line.name} cx={shownX} cy={y(line.values[shown]!)} r="4" fill={line.color} className="hc-dot" />)}
        </g> : null}
      </svg>
    </div>
  );
}
