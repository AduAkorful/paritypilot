/**
 * Axis maths for the recorded-history charts.
 *
 * The record of a market has holes: the recorder was off, or the market changed identity. Drawing true
 * time leaves most of the chart empty, so the time axis keeps only recorded stretches and puts a fixed
 * narrow cut between them. Nothing is drawn inside a cut, so no value is ever invented for it.
 */
export type RecordedTime = { observedAtUnix: number; breakBefore: boolean };

export type TimeStretch = { first: number; last: number; fromUnix: number; toUnix: number; x0: number; x1: number };
export type TimeCut = { x: number; seconds: number };
export type TimeTick = { x: number; unix: number };
export type TimeAxis = { xs: number[]; stretches: TimeStretch[]; cuts: TimeCut[]; ticks: TimeTick[] };

const CUT_WIDTH = 9;
/** A stretch is never narrower than this, so a single reading still has room for its dot. */
const MIN_STRETCH_WIDTH = 5;
const TICK_STEPS = [300, 600, 900, 1800, 3600, 7200, 10_800, 21_600, 43_200];
const TICK_SPACING = 68;

export function compressedTimeAxis(points: readonly RecordedTime[], left: number, right: number): TimeAxis {
  if (points.length === 0 || right <= left) return { xs: [], stretches: [], cuts: [], ticks: [] };
  const runs: Array<{ first: number; last: number }> = [];
  points.forEach((point, index) => {
    if (index === 0 || point.breakBefore) runs.push({ first: index, last: index });
    else runs.at(-1)!.last = index;
  });
  const width = right - left;
  const cutWidth = runs.length > 1 ? Math.min(CUT_WIDTH, (width * 0.35) / (runs.length - 1)) : 0;
  const minWidth = Math.min(MIN_STRETCH_WIDTH, (width * 0.25) / runs.length);
  const durations = runs.map(run => Math.max(0, points[run.last]!.observedAtUnix - points[run.first]!.observedAtUnix));
  const recorded = durations.reduce((sum, value) => sum + value, 0);
  const spare = width - cutWidth * (runs.length - 1) - minWidth * runs.length;

  const xs = new Array<number>(points.length).fill(left);
  const stretches: TimeStretch[] = [];
  const cuts: TimeCut[] = [];
  let cursor = left;
  runs.forEach((run, index) => {
    // With nothing but single readings there is no duration to share out, so they are spread evenly.
    const extra = recorded > 0 ? spare * (durations[index]! / recorded) : spare / runs.length;
    const x0 = cursor;
    const x1 = cursor + minWidth + extra;
    const fromUnix = points[run.first]!.observedAtUnix;
    const toUnix = points[run.last]!.observedAtUnix;
    for (let i = run.first; i <= run.last; i++) {
      xs[i] = toUnix > fromUnix
        ? x0 + minWidth / 2 + ((points[i]!.observedAtUnix - fromUnix) / (toUnix - fromUnix)) * extra
        : (x0 + x1) / 2;
    }
    stretches.push({ first: run.first, last: run.last, fromUnix, toUnix, x0, x1 });
    cursor = x1;
    const next = runs[index + 1];
    if (next) {
      cuts.push({ x: cursor + cutWidth / 2, seconds: Math.max(0, points[next.first]!.observedAtUnix - toUnix) });
      cursor += cutWidth;
    }
  });
  return { xs, stretches, cuts, ticks: timeTicks(stretches, minWidth, width) };
}

function timeTicks(stretches: readonly TimeStretch[], minWidth: number, width: number): TimeTick[] {
  const wanted = Math.max(2, Math.floor(width / TICK_SPACING));
  const at = (stretch: TimeStretch, unix: number) => stretch.toUnix > stretch.fromUnix
    ? stretch.x0 + minWidth / 2 + ((unix - stretch.fromUnix) / (stretch.toUnix - stretch.fromUnix)) * (stretch.x1 - stretch.x0 - minWidth)
    : (stretch.x0 + stretch.x1) / 2;
  for (const step of TICK_STEPS) {
    const found: TimeTick[] = [];
    for (const stretch of stretches) {
      for (let unix = Math.ceil(stretch.fromUnix / step) * step; unix <= stretch.toUnix; unix += step) found.push({ x: at(stretch, unix), unix });
    }
    if (found.length > wanted * 2) continue;
    const kept: TimeTick[] = [];
    for (const tick of found) if (kept.length === 0 || tick.x - kept.at(-1)!.x >= TICK_SPACING) kept.push(tick);
    if (kept.length >= 2) return kept;
  }
  // Too short a record for round times: name its two ends instead.
  const first = stretches[0]!;
  const last = stretches.at(-1)!;
  const ends = [{ x: at(first, first.fromUnix), unix: first.fromUnix }, { x: at(last, last.toUnix), unix: last.toUnix }];
  return ends[1]!.x - ends[0]!.x >= TICK_SPACING ? ends : [ends[1]!];
}

/** Round gridline values covering [min, max], about `target` of them. */
export function niceTicks(min: number, max: number, target = 4): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0, 1];
  if (max < min) [min, max] = [max, min];
  if (max === min) { min -= Math.abs(min) || 1; max += Math.abs(max) || 1; }
  const rough = (max - min) / Math.max(1, target);
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map(factor => factor * power).find(value => value >= rough) ?? 10 * power;
  const ticks: number[] = [];
  for (let index = Math.floor(min / step + 1e-9); index * step < max - step * 1e-9; index++) ticks.push(index * step);
  ticks.push(Math.ceil(max / step - 1e-9) * step);
  return ticks.map(value => Number(value.toPrecision(12)));
}

/** Runs of neighbouring readings that have a value. A run never crosses a missing value or a break in the record. */
export function valueRuns(values: ReadonlyArray<number | null>, points: readonly RecordedTime[]): number[][] {
  const runs: number[][] = [];
  let open = false;
  values.forEach((value, index) => {
    if (value === null || points[index]?.breakBefore) open = false;
    if (value === null) return;
    if (open) runs.at(-1)!.push(index);
    else runs.push([index]);
    open = true;
  });
  return runs;
}

/** "45m", "3h 49m", "2d 4h" */
export function durationLabel(seconds: number): string {
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
  return hours % 24 ? `${Math.floor(hours / 24)}d ${hours % 24}h` : `${Math.floor(hours / 24)}d`;
}
