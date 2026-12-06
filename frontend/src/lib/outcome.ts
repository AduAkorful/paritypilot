import type { OutcomeChoiceView, OutcomeRoute, OutcomeRouteView } from "@paritypilot/domain";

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

/** The amount at risk the boards compare outcome prices at. */
export const BACKING_AT_RISK_MICRO = 5_000_000n;

export type BestRoute = { route: OutcomeRoute; pricePpm: string; cheaperByMicro: string | null };

/**
 * The cheaper priced way to back one outcome, with what each 1.00 of payout costs. `cheaperByMicro` is how much
 * more it pays than the other way if the outcome wins, when both are priced. Null when neither way has a price.
 */
export function bestRoute(choice: OutcomeChoiceView): BestRoute | null {
  const priced = (view: OutcomeRouteView) => view.available && view.effectivePricePpm !== null && /^[1-9]\d*$/.test(view.effectivePricePpm) ? view.effectivePricePpm : null;
  const direct = priced(choice.direct), indirect = priced(choice.indirect);
  const route: OutcomeRoute | null = choice.cheaper && priced(choice[choice.cheaper]) ? choice.cheaper : direct ? "direct" : indirect ? "indirect" : null;
  if (route === null) return null;
  const both = direct !== null && indirect !== null && choice.cheaper === route && choice.advantageMicro !== null && /^[1-9]\d*$/.test(choice.advantageMicro);
  return { route, pricePpm: (route === "direct" ? direct : indirect)!, cheaperByMicro: both ? choice.advantageMicro : null };
}

export type BackingSummary = { priced: number; lowPpm: string; highPpm: string; viaOthers: number };

/** Across one market: the lowest and highest best price to back an outcome, and how many are cheaper by buying NO on the others. */
export function backingSummary(outcomes: readonly OutcomeChoiceView[]): BackingSummary | null {
  const best = outcomes.flatMap(choice => bestRoute(choice) ?? []);
  if (best.length === 0) return null;
  const prices = best.map(item => BigInt(item.pricePpm)).sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  return {
    priced: best.length, lowPpm: prices[0]!.toString(), highPpm: prices.at(-1)!.toString(),
    viaOthers: best.filter(item => item.route === "indirect" && item.cheaperByMicro !== null).length,
  };
}
