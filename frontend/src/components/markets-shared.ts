import { signedDriftPpm } from "@paritypilot/domain";
import type { ParityOutcome } from "@/components/parity-bar";
import { gapDirection } from "@/lib/parity";

const PPM_PER_POINT = 10_000;

/** Pairs outcome names with their YES prices (0..1) for the parity bar. Missing prices stay null, never zero. */
export function outcomesOf(labels: readonly string[], prices: readonly number[] | null | undefined): ParityOutcome[] {
  return labels.map((name, index) => ({ name, price: prices?.[index] ?? null }));
}

/** Signed distance of the YES prices' sum from 100% in ppm, or null when any price is missing. */
export function driftOf(prices: readonly number[] | null | undefined): number | null {
  if (!prices || prices.length === 0 || prices.some(price => !Number.isFinite(price))) return null;
  return signedDriftPpm(prices);
}

/** "4.0 over", "1.2 under" or "at 100%": how far the three prices sit from 100%, in points. Display only. */
export function gapWords(driftPpm: number | null): string {
  const direction = gapDirection(driftPpm);
  if (direction === null || driftPpm === null) return "no live price";
  if (direction === "even") return "at 100%";
  return `${(Math.abs(driftPpm) / PPM_PER_POINT).toFixed(1)} ${direction}`;
}

/** Where a market came from and who vouched for it, in the words shown beside its name. */
export function marketOrigin(market: { source: string; reviewedBy?: "operator" | "automatic" }): string {
  if (market.source === "controlled_demo") return "Controlled Devnet market";
  return market.reviewedBy === "automatic" ? "Listed automatically" : "Reviewed market";
}
