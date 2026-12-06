import type { PublicStats } from "@paritypilot/domain";

/** Display helpers for parity figures. Inputs are integer ppm of 100%; outputs are labels only, never arithmetic inputs. */

const PPM_PER_POINT = 10_000;

/** Sum of a market's YES prices, e.g. 1_040_000 ppm of drift 40_000 → "104.0%". */
export function yesSumLabel(driftPpm: number | null | undefined): string {
  if (driftPpm === null || driftPpm === undefined || !Number.isFinite(driftPpm)) return "—";
  return `${((1_000_000 + driftPpm) / PPM_PER_POINT).toFixed(1)}%`;
}

/** Signed gap from 100% in percentage points, e.g. 40_000 → "+4.0 pts", -2_500 → "−0.3 pts". */
export function gapLabel(driftPpm: number | null | undefined): string {
  if (driftPpm === null || driftPpm === undefined || !Number.isFinite(driftPpm)) return "—";
  const points = Math.abs(driftPpm) / PPM_PER_POINT;
  const rounded = points.toFixed(1);
  if (rounded === "0.0") return "0.0 pts";
  return `${driftPpm > 0 ? "+" : "−"}${rounded} pts`;
}

/** Unsigned gap size for averages and maxima. */
export function gapSizeLabel(absolutePpm: number | null | undefined): string {
  if (absolutePpm === null || absolutePpm === undefined || !Number.isFinite(absolutePpm)) return "—";
  return `${(Math.abs(absolutePpm) / PPM_PER_POINT).toFixed(1)} pts`;
}

export function shareLabel(share: number | null | undefined): string {
  if (share === null || share === undefined || !Number.isFinite(share)) return "—";
  const percent = share * 100;
  if (percent > 0 && percent < 1) return "<1%";
  if (percent < 100 && percent > 99) return ">99%";
  return `${Math.round(percent)}%`;
}

export function gapDirection(driftPpm: number | null | undefined): "over" | "under" | "even" | null {
  if (driftPpm === null || driftPpm === undefined || !Number.isFinite(driftPpm)) return null;
  if (Math.abs(driftPpm) < 500) return "even";
  return driftPpm > 0 ? "over" : "under";
}

/** Which basket a gap favours before fees: prices summing above 100% make NO legs cheap, below 100% make YES legs cheap. */
export function gapMeaning(driftPpm: number | null | undefined): string {
  const direction = gapDirection(driftPpm);
  if (direction === "over") return "YES prices add up to more than 100%, so a NO basket is priced below its payout before fees.";
  if (direction === "under") return "YES prices add up to less than 100%, so a YES basket is priced below its payout before fees.";
  if (direction === "even") return "Prices add up to about 100%. No basket has an edge before fees.";
  return "No live price right now.";
}

/** SVG polyline segments for a spark series; nulls break the line so missing data is never drawn as flat. */
export function sparkSegments(series: ReadonlyArray<{ driftPpm: number | null }>, width: number, height: number, scalePpm: number): string[] {
  if (series.length < 2 || scalePpm <= 0) return [];
  const segments: string[] = [];
  let current: string[] = [];
  const middle = height / 2;
  series.forEach((point, index) => {
    if (point.driftPpm === null) {
      if (current.length > 1) segments.push(current.join(" "));
      current = [];
      return;
    }
    const clamped = Math.max(-scalePpm, Math.min(scalePpm, point.driftPpm));
    const x = (index / (series.length - 1)) * width;
    const y = middle - (clamped / scalePpm) * middle;
    current.push(`${x.toFixed(1)},${y.toFixed(1)}`);
  });
  if (current.length > 1) segments.push(current.join(" "));
  return segments;
}

/** True once there is anything real to show. A row of zeros says less than no row. */
export function hasVerifiedActivity(stats: Pick<PublicStats, "completedBaskets" | "swapTransactions"> | null | undefined): boolean {
  return !!stats && (stats.completedBaskets > 0 || stats.swapTransactions > 0);
}
