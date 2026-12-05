import type { LegQuote, LegQuoteResult } from "./surplus.js";

/**
 * Backing one outcome of a market in which exactly one outcome wins.
 *
 * Direct: buy YES on the outcome. It pays its quantity if the outcome wins and nothing otherwise.
 * Indirect: buy the same quantity q of NO on every other outcome. With n outcomes it pays (n-1)·q if the
 * outcome wins and (n-2)·q if any other one wins, so (n-2)·q comes back whatever happens and the extra q is
 * the bet. The amount at risk is what was paid minus what comes back in the worst normal result.
 *
 * Everything here is for a normal resolution. A cancelled market pays by its own rules; under the rule that
 * resolves every outcome NO, the direct route pays nothing and the indirect route pays (n-1)·q.
 * Quantities and amounts are micro-units.
 */
export type OutcomeRoute = "direct" | "indirect";
export type OutcomeSide = "yes" | "no";
export type OutcomeQuoter = (side: OutcomeSide, leg: number, inputMicro: bigint) => LegQuoteResult;
export type OutcomeLeg = LegQuote & { leg: number; held: boolean };
/** A leg already bought: what it cost and what it holds. */
export type HeldOutcomeLeg = { leg: number; spent: bigint; acquired: bigint };

export type OutcomeRouteQuote = {
  route: OutcomeRoute;
  side: OutcomeSide;
  target: number;
  legs: OutcomeLeg[];
  /** Total paid across the legs: the capital tied up until the market settles. */
  spendMicro: bigint;
  /** Lowest payout if the outcome wins, every buy filling at its minimum. */
  winPayoutMicro: bigint;
  /** Lowest payout across the results where another outcome wins. */
  otherwisePayoutMicro: bigint;
  /** Payout where a cancelled market resolves every outcome NO. */
  allNoPayoutMicro: bigint;
  /** Paid minus the worst normal payout: what is lost if the outcome does not win. */
  atRiskMicro: bigint;
  /** Win payout minus paid. */
  winProfitMicro: bigint;
  /** The same at expected fills rather than minimum fills. */
  expectedWinProfitMicro: bigint;
  /** At-risk amount per 1.000000 of extra payout when the outcome wins, in millionths. Null when nothing extra is paid. */
  effectivePricePpm: bigint | null;
};

export type OutcomeRouteResult = { ok: true; quote: OutcomeRouteQuote } | { ok: false; route: OutcomeRoute; reason: "unquotable" | "too_small" | "no_liquidity" };

export const outcomeRouteSide = (route: OutcomeRoute): OutcomeSide => route === "direct" ? "yes" : "no";
export const outcomeRouteOf = (side: OutcomeSide): OutcomeRoute => side === "yes" ? "direct" : "indirect";

/** The legs a route buys, in the order they are bought. */
export function outcomeRouteLegs(route: OutcomeRoute, target: number, legCount: number): number[] {
  if (!Number.isInteger(legCount) || legCount < 2 || !Number.isInteger(target) || target < 0 || target >= legCount) throw new Error("Invalid outcome");
  return route === "direct" ? [target] : Array.from({ length: legCount }, (_, leg) => leg).filter(leg => leg !== target);
}

const SEARCH_STEPS = 64;

/** Smallest input whose minimum output reaches `quantity`, or null when `ceiling` does not reach it. */
function minimalInput(quote: (input: bigint) => LegQuoteResult, quantity: bigint, ceiling: bigint): LegQuote | null | "unquotable" {
  if (ceiling < 1n) return null;
  const top = quote(ceiling);
  if (!top.ok) return "unquotable";
  if (top.quote.minimumOutput < quantity) return null;
  let lo = 1n, hi = ceiling, best = top.quote;
  for (let step = 0; step < SEARCH_STEPS && lo < hi; step++) {
    const mid = (lo + hi) / 2n;
    const result = quote(mid);
    if (!result.ok) return "unquotable";
    if (result.quote.minimumOutput >= quantity) { hi = mid; best = result.quote; } else lo = mid + 1n;
  }
  return best;
}

function summarize(route: OutcomeRoute, target: number, legCount: number, legs: OutcomeLeg[]): OutcomeRouteQuote {
  const side = outcomeRouteSide(route);
  const spend = legs.reduce((sum, leg) => sum + leg.input, 0n);
  const payout = (winner: number, pick: (leg: OutcomeLeg) => bigint) =>
    legs.reduce((sum, leg) => sum + (side === "yes" ? (leg.leg === winner ? pick(leg) : 0n) : (leg.leg === winner ? 0n : pick(leg))), 0n);
  const minimum = (leg: OutcomeLeg) => leg.minimumOutput, expected = (leg: OutcomeLeg) => leg.expectedOutput;
  const win = payout(target, minimum);
  let otherwise: bigint | null = null;
  for (let winner = 0; winner < legCount; winner++) {
    if (winner === target) continue;
    const value = payout(winner, minimum);
    if (otherwise === null || value < otherwise) otherwise = value;
  }
  const worst = otherwise ?? 0n;
  const atRisk = spend - worst, extra = win - worst;
  return {
    route, side, target, legs, spendMicro: spend, winPayoutMicro: win, otherwisePayoutMicro: worst,
    allNoPayoutMicro: side === "yes" ? 0n : legs.reduce((sum, leg) => sum + leg.minimumOutput, 0n),
    atRiskMicro: atRisk, winProfitMicro: win - spend, expectedWinProfitMicro: payout(target, expected) - spend,
    effectivePricePpm: extra > 0n ? atRisk * 1_000_000n / extra : null,
  };
}

type Limit = { capitalMicro: bigint } | { atRiskMicro: bigint; capitalCeilingMicro: bigint };

/**
 * Sizes one route. With `capitalMicro` it spends at most that much in total. With `atRiskMicro` it finds the
 * largest position whose at-risk amount stays within it, never paying more than `capitalCeilingMicro`.
 * Held legs keep what they actually cost and hold; the remaining legs are sized to match the smallest of them.
 */
export function sizeOutcomeRoute(quoter: OutcomeQuoter, legCount: number, target: number, route: OutcomeRoute, limit: Limit, held: readonly HeldOutcomeLeg[] = []): OutcomeRouteResult {
  const side = outcomeRouteSide(route);
  const order = outcomeRouteLegs(route, target, legCount);
  const fail = (reason: "unquotable" | "too_small" | "no_liquidity"): OutcomeRouteResult => ({ ok: false, route, reason });
  if (held.some(item => !order.includes(item.leg) || item.spent < 0n || item.acquired <= 0n) || new Set(held.map(item => item.leg)).size !== held.length) throw new Error("Invalid held leg");
  const heldLegs: OutcomeLeg[] = held.map(item => ({ leg: item.leg, held: true, input: item.spent, expectedOutput: item.acquired, minimumOutput: item.acquired, fee: 0n }));
  const open = order.filter(leg => !held.some(item => item.leg === leg));
  const assemble = (bought: OutcomeLeg[]) => summarize(route, target, legCount, order.map(leg => [...heldLegs, ...bought].find(item => item.leg === leg)!));
  if (open.length === 0) return { ok: true, quote: assemble([]) };

  const spentAlready = heldLegs.reduce((sum, leg) => sum + leg.input, 0n);
  const capital = "capitalMicro" in limit ? limit.capitalMicro : limit.capitalCeilingMicro;
  const remaining = capital - spentAlready;
  if (remaining < BigInt(open.length)) return fail("too_small");
  const within = (quote: OutcomeRouteQuote) => quote.spendMicro <= capital && ("capitalMicro" in limit || quote.atRiskMicro <= limit.atRiskMicro);

  if (route === "direct") {
    // One leg, so paying is the at-risk amount: spend exactly what the limit allows.
    const input = "capitalMicro" in limit ? remaining : (limit.atRiskMicro < remaining ? limit.atRiskMicro : remaining);
    if (input < 1n) return fail("too_small");
    const result = quoter(side, target, input);
    if (!result.ok) return fail("unquotable");
    if (result.quote.minimumOutput <= 0n) return fail("too_small");
    return { ok: true, quote: assemble([{ ...result.quote, leg: target, held: false }]) };
  }

  /** Every open leg bought for the same quantity, each at its smallest input. */
  let failed = false;
  const at = (quantity: bigint): OutcomeRouteQuote | null => {
    const bought: OutcomeLeg[] = [];
    let left = remaining;
    for (const [index, leg] of open.entries()) {
      // Leave at least one micro-unit for each leg still to come.
      const found = minimalInput(input => quoter(side, leg, input), quantity, left - BigInt(open.length - index - 1));
      if (found === "unquotable") { failed = true; return null; }
      if (!found) return null;
      bought.push({ ...found, leg, held: false });
      left -= found.input;
    }
    const quote = assemble(bought);
    return within(quote) ? quote : null;
  };
  // Held legs fix the quantity to match; otherwise no leg can return more than the whole remaining capital buys.
  let ceiling: bigint | null = heldLegs.length ? heldLegs.reduce((min, leg) => leg.minimumOutput < min ? leg.minimumOutput : min, heldLegs[0]!.minimumOutput) : null;
  if (ceiling === null) {
    for (const leg of open) {
      const result = quoter(side, leg, remaining);
      if (!result.ok) return fail("unquotable");
      if (ceiling === null || result.quote.minimumOutput < ceiling) ceiling = result.quote.minimumOutput;
    }
  }
  if (ceiling === null || ceiling < 1n) return fail("no_liquidity");
  let best = at(ceiling);
  if (!best && !failed) {
    let lo = 1n, hi = ceiling - 1n;
    for (let step = 0; step < SEARCH_STEPS && lo <= hi && !failed; step++) {
      const mid = (lo + hi) / 2n;
      const quote = at(mid);
      if (quote) { best = quote; lo = mid + 1n; } else hi = mid - 1n;
    }
  }
  if (failed) return fail("unquotable");
  return best ? { ok: true, quote: best } : fail("too_small");
}

export type OutcomeComparison = {
  target: number;
  atRiskMicro: bigint;
  /** The amount both routes were actually sized to: lower than asked when the capital ceiling held the indirect route back. */
  comparedAtRiskMicro: bigint;
  direct: OutcomeRouteResult;
  indirect: OutcomeRouteResult;
  /** The route that pays more if the outcome wins for the same amount at risk; null when only one can be quoted or they tie. */
  cheaper: OutcomeRoute | null;
  /** How much more the cheaper route makes if the outcome wins, at minimum fills. */
  advantageMicro: bigint | null;
};

/** Both routes sized to the same amount at risk, so the only difference left is what a win pays. */
export function compareOutcomeRoutes(quoter: OutcomeQuoter, legCount: number, target: number, atRiskMicro: bigint, capitalCeilingMicro: bigint): OutcomeComparison {
  if (atRiskMicro <= 0n || capitalCeilingMicro < atRiskMicro) throw new Error("Invalid amount");
  const limit = { atRiskMicro, capitalCeilingMicro };
  const indirect = sizeOutcomeRoute(quoter, legCount, target, "indirect", limit);
  // The indirect route ties up far more than it risks, so the capital ceiling can stop it short of the amount.
  // Both routes are then shown at the amount it reached, or the comparison would set a larger bet beside a smaller one.
  const reached = indirect.ok && indirect.quote.atRiskMicro > 0n && indirect.quote.atRiskMicro * 100n < atRiskMicro * 99n ? indirect.quote.atRiskMicro : null;
  const direct = sizeOutcomeRoute(quoter, legCount, target, "direct", reached === null ? limit : { atRiskMicro: reached, capitalCeilingMicro });
  let cheaper: OutcomeRoute | null = null, advantage: bigint | null = null;
  if (direct.ok && indirect.ok) {
    // The two searches land within a few micro-units of the same at-risk amount; the price per unit of payout
    // removes that difference from the comparison.
    const d = direct.quote.effectivePricePpm, i = indirect.quote.effectivePricePpm;
    if (d !== null && i !== null && d !== i) {
      cheaper = i < d ? "indirect" : "direct";
      const gain = (cheaper === "indirect" ? indirect : direct).quote.winProfitMicro - (cheaper === "indirect" ? direct : indirect).quote.winProfitMicro;
      advantage = gain > 0n ? gain : 0n;
    }
  }
  return { target, atRiskMicro, comparedAtRiskMicro: reached ?? atRiskMicro, direct, indirect, cheaper, advantageMicro: advantage };
}

/** One route as it travels over HTTP: exact integers as decimal strings. */
export type OutcomeRouteView =
  | { available: true; route: OutcomeRoute; side: OutcomeSide; legs: { leg: number; inputMicro: string; expectedOutputMicro: string; minimumOutputMicro: string }[];
      spendMicro: string; winPayoutMicro: string; otherwisePayoutMicro: string; allNoPayoutMicro: string; atRiskMicro: string;
      winProfitMicro: string; expectedWinProfitMicro: string; effectivePricePpm: string | null }
  | { available: false; route: OutcomeRoute; reason: string };
export type OutcomeChoiceView = { leg: number; label: string; comparedAtRiskMicro: string; direct: OutcomeRouteView; indirect: OutcomeRouteView; cheaper: OutcomeRoute | null; advantageMicro: string | null };
/** Both routes for every outcome of one market, from one snapshot. */
export type OutcomeQuoteView = {
  groupAddress: string; amountMicro: string; capitalCeilingMicro: string;
  observedAtUnix: number; validUntilUnix: number; slot: string; outcomes: OutcomeChoiceView[];
};

/** Every trading market's outcome prices at one amount at risk. A market that cannot be priced now is left out. */
export type OutcomeBoardView = { amountMicro: string; markets: (OutcomeQuoteView & { name: string })[] };

export function outcomeRouteView(result: OutcomeRouteResult): OutcomeRouteView {
  if (!result.ok) return { available: false, route: result.route, reason: result.reason };
  const quote = result.quote;
  return {
    available: true, route: quote.route, side: quote.side,
    legs: quote.legs.map(leg => ({ leg: leg.leg, inputMicro: leg.input.toString(), expectedOutputMicro: leg.expectedOutput.toString(), minimumOutputMicro: leg.minimumOutput.toString() })),
    spendMicro: quote.spendMicro.toString(), winPayoutMicro: quote.winPayoutMicro.toString(), otherwisePayoutMicro: quote.otherwisePayoutMicro.toString(),
    allNoPayoutMicro: quote.allNoPayoutMicro.toString(), atRiskMicro: quote.atRiskMicro.toString(), winProfitMicro: quote.winProfitMicro.toString(),
    expectedWinProfitMicro: quote.expectedWinProfitMicro.toString(), effectivePricePpm: quote.effectivePricePpm?.toString() ?? null,
  };
}
