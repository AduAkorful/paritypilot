import type { TokenAmount } from "./types.js";
import { searchBestQuantity } from "./quantity-search.js";
import { supportedOutcomeCount } from "./outcomes.js";

export const PRESET_BUDGETS_MICRO = [5_000_000n, 10_000_000n, 25_000_000n] as const;
export const DEFAULT_SLIPPAGE_BPS = 100;
export const DEFAULT_BUDGET_MICRO = 10_000_000n;
export const MAX_BUDGET_MICRO = 100_000_000n;
/** Nobody has read the rules of an automatically listed market, so less can be put into one. */
export const AUTOMATIC_BASKET_LIMIT_MICRO = 25_000_000n;
export const AUTOMATIC_WALLET_MARKET_LIMIT_MICRO = 50_000_000n;
export const QUOTE_MAX_AGE_SECONDS = 5;
/**
 * How long a wallet has to approve prepared terms. The prepared transaction carries its own minimum
 * output and a recent blockhash, so the chain refuses a worse price or a late send by itself. The
 * quote and its simulation must still agree within QUOTE_MAX_AGE_SECONDS of chain time.
 */
export const APPROVAL_WINDOW_SECONDS = 30;
export const MUSDC_SYMBOL = "mUSDC";

export type BlockReason =
  | "invalid_budget"
  | "missing_quote"
  | "stale_quote"
  | "unquotable"
  | "non_positive_surplus"
  | "search_incomplete";

export type DriftDirection = "overround" | "underround" | "flat";

export type DisplayedDrift = {
  sum: number;
  drift: number;
  direction: DriftDirection;
};

export type LegQuote = {
  input: bigint;
  expectedOutput: bigint;
  minimumOutput: bigint;
  fee: bigint;
};

export type LegQuoteResult =
  | { ok: true; quote: LegQuote }
  | { ok: false; reason: "missing_quote" | "stale_quote" | "unquotable" };

export type LegQuoter = (leg: number, inputMicro: bigint) => LegQuoteResult;

export type BasketRequest = {
  /** Number of outcomes in the market. */
  legCount: number;
  budgetMicro: bigint;
  quotedAtUnix: number;
  nowUnix: number;
  maxAgeSeconds?: number;
  solFeeLamports: bigint;
  /** Outcomes already bought and confirmed, in order from the first. */
  reconciledLegs?: readonly { spent: bigint; acquired: bigint }[];
};

export type EligibleBasket = {
  ok: true;
  eligible: true;
  budgetMicro: bigint;
  legs: LegQuote[];
  totalSpendMicro: bigint;
  protectedPayoutMicro: bigint;
  protectedSurplusMicro: bigint;
  optimisticPayoutMicro: bigint;
  optimisticSurplusMicro: bigint;
  cancellationPayoutMicro: bigint;
  equalQuantityMicro: bigint;
  solFeeLamports: bigint;
  /** Candidate search is exhaustive only when the feasible quantity range is small. */
  sizingCoverage?: "exhaustive" | "bounded";
};

export type BlockedBasket = {
  ok: false;
  eligible: false;
  reason: BlockReason;
  solFeeLamports: bigint;
};

export type BasketEvaluation = EligibleBasket | BlockedBasket;

export function musdc(amount: bigint): TokenAmount {
  return { amount, decimals: 6, symbol: MUSDC_SYMBOL };
}

/** Displayed YES-price drift. This does not mark a group executable. */
export function displayedDrift(yesPrices: readonly number[]): DisplayedDrift {
  const sum = yesPrices.reduce((total, price) => total + price, 0);
  const drift = sum - 1;
  const direction: DriftDirection = drift > 0 ? "overround" : drift < 0 ? "underround" : "flat";
  return { sum, drift, direction };
}

/**
 * Lowest payout of NO held on every outcome. Whichever outcome wins, its NO pays nothing and every
 * other NO pays one each, so the worst result is the total less the largest holding.
 */
export function protectedPayout(...quantities: bigint[]): bigint {
  if (quantities.length === 0) return 0n;
  return sum(quantities) - quantities.reduce((max, value) => value > max ? value : max);
}

export function compareByProtectedSurplus(
  a: { protectedSurplusMicro: bigint },
  b: { protectedSurplusMicro: bigint },
): number {
  if (a.protectedSurplusMicro === b.protectedSurplusMicro) return 0;
  return a.protectedSurplusMicro > b.protectedSurplusMicro ? -1 : 1;
}

export function evaluateFixedQuotes(
  legs: LegQuote[],
  solFeeLamports: bigint,
): EligibleBasket | (BlockedBasket & { optimisticSurplusMicro: bigint }) {
  const totalSpendMicro = sum(legs.map(leg => leg.input));
  const protectedPayoutMicro = protectedPayout(...legs.map(leg => leg.minimumOutput));
  const optimisticPayoutMicro = protectedPayout(...legs.map(leg => leg.expectedOutput));
  const protectedSurplusMicro = protectedPayoutMicro - totalSpendMicro;
  const optimisticSurplusMicro = optimisticPayoutMicro - totalSpendMicro;
  const cancellationPayoutMicro = sum(legs.map(leg => leg.minimumOutput));
  const equalQuantityMicro = lowest(legs.map(leg => leg.minimumOutput));
  if (protectedSurplusMicro <= 0n) {
    return {
      ok: false,
      eligible: false,
      reason: "non_positive_surplus",
      solFeeLamports,
      optimisticSurplusMicro,
    };
  }
  return {
    ok: true,
    eligible: true,
    budgetMicro: totalSpendMicro,
    legs,
    totalSpendMicro,
    protectedPayoutMicro,
    protectedSurplusMicro,
    optimisticPayoutMicro,
    optimisticSurplusMicro,
    cancellationPayoutMicro,
    equalQuantityMicro,
    solFeeLamports,
  };
}

type SizedBasket = {
  best: { quantity: bigint; surplus: bigint; value: LegQuote[] } | null;
  exhaustive: boolean;
  fixed: (LegQuote | undefined)[];
};

function sizeBasket(quoter: LegQuoter, request: BasketRequest): SizedBasket | BlockedBasket {
  const maxAge = request.maxAgeSeconds ?? QUOTE_MAX_AGE_SECONDS;
  if (!supportedOutcomeCount(request.legCount) || request.budgetMicro <= 0n || request.budgetMicro > MAX_BUDGET_MICRO) {
    return blocked("invalid_budget", request.solFeeLamports);
  }
  if (request.quotedAtUnix > request.nowUnix || request.nowUnix - request.quotedAtUnix > maxAge) {
    return blocked("stale_quote", request.solFeeLamports);
  }

  const settled = request.reconciledLegs ?? [];
  const fixed: (LegQuote | undefined)[] = settled.map(leg => ({ input: leg.spent, expectedOutput: leg.acquired, minimumOutput: leg.acquired, fee: 0n }));
  const remainingBudget = request.budgetMicro - sum(settled.map(leg => leg.spent));
  // At least one outcome must still be open to buy.
  if (settled.length >= request.legCount || remainingBudget <= 0n || settled.some(leg => leg.spent <= 0n || leg.acquired <= 0n)) {
    return blocked("invalid_budget", request.solFeeLamports);
  }
  const caps: bigint[] = [];
  for (let leg = 0; leg < request.legCount; leg++) {
    const committed = fixed[leg];
    if (committed) { caps.push(committed.minimumOutput); continue; }
    const probe = quoter(leg, remainingBudget);
    if (!probe.ok) return blocked(probe.reason, request.solFeeLamports);
    if (!validLegQuote(probe.quote, remainingBudget)) return blocked("unquotable", request.solFeeLamports);
    caps.push(probe.quote.minimumOutput);
  }
  let hi = lowest(caps);
  let lo = 1n, feasibleMax = 0n;
  // Feasibility (total cost within budget) is monotonic when leg outputs are
  // monotonic. Profitability is deliberately excluded from this search.
  while (lo <= hi) {
    const mid = (lo + hi) / 2n;
    const sized = sizeForQuantity(quoter, request.legCount, mid, request.budgetMicro, fixed, remainingBudget);
    if (sized === "quote_failed") return blocked("unquotable", request.solFeeLamports);
    if (sized) { feasibleMax = mid; lo = mid + 1n; } else hi = mid - 1n;
  }
  if (!feasibleMax) return blocked("non_positive_surplus", request.solFeeLamports);
  // Size for the highest protected surplus, not the largest feasible quantity: past the
  // peak, extra size only adds price impact and drives the guaranteed result toward zero.
  const search = searchBestQuantity(feasibleMax, quantity => {
    const sized = sizeForQuantity(quoter, request.legCount, quantity, request.budgetMicro, fixed, remainingBudget);
    if (sized === "quote_failed" || sized === null) return sized;
    return { surplus: sized.surplus, value: sized.legs };
  });
  if (search === "quote_failed") return blocked("unquotable", request.solFeeLamports);
  return { best: search.best, exhaustive: search.exhaustive, fixed };
}

export function evaluateBasket(quoter: LegQuoter, request: BasketRequest): BasketEvaluation {
  const sized = sizeBasket(quoter, request);
  if ("ok" in sized) return sized;
  const best = sized.best && evaluateFixedQuotes(sized.best.value, request.solFeeLamports);
  if (!best?.ok) return blocked(sized.exhaustive ? "non_positive_surplus" : "search_incomplete", request.solFeeLamports);
  return {
    ...best,
    equalQuantityMicro: sized.best!.quantity,
    budgetMicro: request.budgetMicro,
    sizingCoverage: sized.exhaustive ? "exhaustive" : "bounded",
  };
}

export type BasketCompletion = {
  ok: true;
  legs: LegQuote[];
  totalSpendMicro: bigint;
  protectedPayoutMicro: bigint;
  /** Guaranteed result of the whole basket after completion; negative when finishing locks in a loss. */
  protectedSurplusMicro: bigint;
  optimisticSurplusMicro: bigint;
  equalQuantityMicro: bigint;
  /** Loss the completed basket guarantees under normal resolution; zero when completion is profitable. */
  lockedLossMicro: bigint;
  /** Worst normal-resolution result of stopping now with only the reconciled legs. */
  worstIfStoppedMicro: bigint;
  sizingCoverage: "exhaustive" | "bounded";
};

/**
 * Size the remaining legs of a partly filled NO basket for the best guaranteed result,
 * even when that result is a loss. Completion is offered only when it is strictly better
 * than the worst case of stopping, so a user who accepts a shown loss always reduces risk.
 */
export function evaluateCompletion(quoter: LegQuoter, request: BasketRequest): BasketCompletion | BlockedBasket {
  const held = request.reconciledLegs ?? [];
  if (held.length === 0) return blocked("invalid_budget", request.solFeeLamports);
  const sized = sizeBasket(quoter, request);
  if ("ok" in sized) return sized;
  if (!sized.best) return blocked(sized.exhaustive ? "non_positive_surplus" : "search_incomplete", request.solFeeLamports);
  const worstIfStoppedMicro = worstNoResultIfStopped(held);
  if (sized.best.surplus <= worstIfStoppedMicro) return blocked("non_positive_surplus", request.solFeeLamports);
  const legs = sized.best.value;
  const totalSpendMicro = sum(legs.map(leg => leg.input));
  const protectedPayoutMicro = protectedPayout(...legs.map(leg => leg.minimumOutput));
  const optimisticPayoutMicro = protectedPayout(...legs.map(leg => leg.expectedOutput));
  const protectedSurplusMicro = protectedPayoutMicro - totalSpendMicro;
  return {
    ok: true,
    legs,
    totalSpendMicro,
    protectedPayoutMicro,
    protectedSurplusMicro,
    optimisticSurplusMicro: optimisticPayoutMicro - totalSpendMicro,
    equalQuantityMicro: sized.best.quantity,
    lockedLossMicro: protectedSurplusMicro < 0n ? -protectedSurplusMicro : 0n,
    worstIfStoppedMicro,
    sizingCoverage: sized.exhaustive ? "exhaustive" : "bounded",
  };
}

/** With NO tokens on the held legs only, the worst normal outcome is that a held leg's outcome wins. */
function worstNoResultIfStopped(held: readonly { spent: bigint; acquired: bigint }[]): bigint {
  const spent = held.reduce((sum, leg) => sum + leg.spent, 0n);
  // Each held leg's outcome can win and pay nothing on that leg; the other held NO legs still pay.
  let worstPayout: bigint | null = null;
  for (let winner = 0; winner < held.length; winner++) {
    const payout = held.reduce((sum, leg, index) => sum + (index === winner ? 0n : leg.acquired), 0n);
    if (worstPayout === null || payout < worstPayout) worstPayout = payout;
  }
  return (worstPayout ?? 0n) - spent;
}

/** Cheapest legs that each guarantee `quantity`, with the resulting protected surplus (may be negative). */
function sizeForQuantity(
  quoter: LegQuoter,
  legCount: number,
  quantity: bigint,
  budgetMicro: bigint,
  fixed: (LegQuote | undefined)[],
  remainingBudget: bigint,
): { legs: LegQuote[]; surplus: bigint } | "quote_failed" | null {
  const legs: LegQuote[] = [];
  for (let leg = 0; leg < legCount; leg++) {
    const found = fixed[leg] ?? minimalInput(quoter, leg, quantity, remainingBudget);
    if (found === "quote_failed") return "quote_failed";
    if (!found) return null;
    legs.push(found);
  }
  const spend = sum(legs.map(leg => leg.input));
  if (spend > budgetMicro) return null;
  return { legs, surplus: protectedPayout(...legs.map(leg => leg.minimumOutput)) - spend };
}

function minimalInput(
  quoter: LegQuoter,
  leg: number,
  targetMin: bigint,
  budgetMicro: bigint,
): LegQuote | "quote_failed" | null {
  let lo = 1n;
  let hi = budgetMicro;
  let best: LegQuote | null = null;
  while (lo <= hi) {
    const mid = (lo + hi) / 2n;
    const result = quoter(leg, mid);
    if (!result.ok || !validLegQuote(result.quote, mid)) return "quote_failed";
    if (result.quote.minimumOutput >= targetMin) {
      best = result.quote;
      hi = mid - 1n;
    } else {
      lo = mid + 1n;
    }
  }
  return best;
}

function validLegQuote(quote: LegQuote, requestedInput: bigint): boolean {
  return quote.input === requestedInput && quote.input > 0n && quote.fee >= 0n && quote.expectedOutput >= 0n && quote.minimumOutput >= 0n && quote.minimumOutput <= quote.expectedOutput;
}

function blocked(reason: BlockReason, solFeeLamports: bigint): BlockedBasket {
  return { ok: false, eligible: false, reason, solFeeLamports };
}

function sum(values: readonly bigint[]): bigint {
  return values.reduce((total, value) => total + value, 0n);
}

function lowest(values: readonly bigint[]): bigint {
  return values.reduce((min, value) => value < min ? value : min);
}
