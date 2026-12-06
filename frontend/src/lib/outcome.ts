import type { OutcomeRouteView } from "@paritypilot/domain";

/**
 * The outcome a recorded position backs, or null for a basket. A position that buys YES on one leg backs that
 * leg; one that buys NO on every leg but one backs the leg it leaves out.
 */
export function backedOutcome(legs: readonly { status: string }[], strategy: "yes" | "no" | undefined): number | null {
  const skipped = legs.flatMap((leg, index) => leg.status === "skipped" ? [index] : []);
  if (skipped.length === 0) return null;
  if ((strategy ?? "no") === "yes") return skipped.length === legs.length - 1 ? legs.findIndex(leg => leg.status !== "skipped") : null;
  return skipped.length === 1 ? skipped[0]! : null;
}

/** "31.2¢" for a price in millionths of a dollar per 1.00 of payout. */
export function centsLabel(ppm: string | null | undefined): string | null {
  if (!ppm || !/^\d+$/.test(ppm)) return null;
  return `${(Number(ppm) / 10_000).toFixed(1)}¢`;
}

export const routeTitle = (route: OutcomeRouteView["route"], label: string, others: readonly string[]) =>
  route === "direct" ? `Buy YES on ${label}` : `Buy NO on ${others.join(" and ")}`;
