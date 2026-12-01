import type { TokenAmount } from "./types.js";

export const PRESET_BUDGETS_MICRO = [5_000_000n, 10_000_000n, 25_000_000n] as const;
export const DEFAULT_SLIPPAGE_BPS = 100;
export const DEFAULT_BUDGET_MICRO = 10_000_000n;
export const MAX_BUDGET_MICRO = 100_000_000n;
export const QUOTE_MAX_AGE_SECONDS = 5;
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

export type LegQuoter = (leg: 0 | 1 | 2, inputMicro: bigint) => LegQuoteResult;

export type BasketRequest = {
  budgetMicro: bigint;
  quotedAtUnix: number;
  nowUnix: number;
  maxAgeSeconds?: number;
  solFeeLamports: bigint;
  reconciledFirstLeg?: { spent: bigint; acquired: bigint };
  reconciledSecondLeg?: { spent: bigint; acquired: bigint };
};

export type EligibleBasket = {
  ok: true;
  eligible: true;
  budgetMicro: bigint;
  legs: [LegQuote, LegQuote, LegQuote];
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
export function displayedDrift(yesPrices: [number, number, number]): DisplayedDrift {
  const sum = yesPrices[0] + yesPrices[1] + yesPrices[2];
  const drift = sum - 1;
  const direction: DriftDirection = drift > 0 ? "overround" : drift < 0 ? "underround" : "flat";
  return { sum, drift, direction };
}

export function protectedPayout(m1: bigint, m2: bigint, m3: bigint): bigint {
  const max = m1 > m2 ? (m1 > m3 ? m1 : m3) : m2 > m3 ? m2 : m3;
  return m1 + m2 + m3 - max;
}

export function compareByProtectedSurplus(
  a: { protectedSurplusMicro: bigint },
  b: { protectedSurplusMicro: bigint },
): number {
  if (a.protectedSurplusMicro === b.protectedSurplusMicro) return 0;
  return a.protectedSurplusMicro > b.protectedSurplusMicro ? -1 : 1;
}

export function evaluateFixedQuotes(
  legs: [LegQuote, LegQuote, LegQuote],
  solFeeLamports: bigint,
): EligibleBasket | (BlockedBasket & { optimisticSurplusMicro: bigint }) {
  const totalSpendMicro = legs[0].input + legs[1].input + legs[2].input;
  const protectedPayoutMicro = protectedPayout(
    legs[0].minimumOutput,
    legs[1].minimumOutput,
    legs[2].minimumOutput,
  );
  const optimisticPayoutMicro = protectedPayout(
    legs[0].expectedOutput,
    legs[1].expectedOutput,
    legs[2].expectedOutput,
  );
  const protectedSurplusMicro = protectedPayoutMicro - totalSpendMicro;
  const optimisticSurplusMicro = optimisticPayoutMicro - totalSpendMicro;
  const cancellationPayoutMicro =
    legs[0].minimumOutput + legs[1].minimumOutput + legs[2].minimumOutput;
  const equalQuantityMicro = min3(legs[0].minimumOutput, legs[1].minimumOutput, legs[2].minimumOutput);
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

export function evaluateBasket(quoter: LegQuoter, request: BasketRequest): BasketEvaluation {
  const maxAge = request.maxAgeSeconds ?? QUOTE_MAX_AGE_SECONDS;
  if (request.budgetMicro <= 0n || request.budgetMicro > MAX_BUDGET_MICRO) {
    return blocked("invalid_budget", request.solFeeLamports);
  }
  if (request.quotedAtUnix > request.nowUnix || request.nowUnix - request.quotedAtUnix > maxAge) {
    return blocked("stale_quote", request.solFeeLamports);
  }

  const settled = [request.reconciledFirstLeg, request.reconciledSecondLeg];
  const fixed = settled.map(leg => leg && { input: leg.spent, expectedOutput: leg.acquired, minimumOutput: leg.acquired, fee: 0n });
  const remainingBudget = request.budgetMicro - fixed.reduce((sum, leg) => sum + (leg?.input ?? 0n), 0n);
  if ((settled[1] && !settled[0]) || remainingBudget <= 0n || settled.some(leg => leg && (leg.spent <= 0n || leg.acquired <= 0n))) {
    return blocked("invalid_budget", request.solFeeLamports);
  }
  const caps: bigint[] = [];
  for (const leg of [0, 1, 2] as const) {
    const committed = fixed[leg];
    if (committed) { caps.push(committed.minimumOutput); continue; }
    const probe = quoter(leg, remainingBudget);
    if (!probe.ok) return blocked(probe.reason, request.solFeeLamports);
    if (!validLegQuote(probe.quote, remainingBudget)) return blocked("unquotable", request.solFeeLamports);
    caps.push(probe.quote.minimumOutput);
  }
  let hi = min3(caps[0]!, caps[1]!, caps[2]!);
  let lo = 1n, feasibleMax = 0n;
  // Feasibility (total cost within budget) is monotonic when leg outputs are
  // monotonic. Profitability is deliberately excluded from this search.
  while (lo <= hi) {
    const mid = (lo + hi) / 2n;
    const sized = sizeForQuantity(quoter, mid, request.budgetMicro, request.solFeeLamports, fixed, remainingBudget);
    if (sized === "quote_failed") return blocked("unquotable", request.solFeeLamports);
    if (sized) { feasibleMax = mid; lo = mid + 1n; } else hi = mid - 1n;
  }
  if (!feasibleMax) return blocked("non_positive_surplus", request.solFeeLamports);
  const exhaustive = feasibleMax <= 64n;
  const count = exhaustive ? Number(feasibleMax) : 32;
  const targets = new Set<bigint>();
  for (let i = 1; i <= count; i++) targets.add(exhaustive ? BigInt(i) : 1n + (feasibleMax - 1n) * BigInt(i - 1) / BigInt(count - 1));
  let best: EligibleBasket | null = null;
  for (const target of targets) {
    const sized = sizeForQuantity(quoter, target, request.budgetMicro, request.solFeeLamports, fixed, remainingBudget);
    if (sized === "quote_failed") return blocked("unquotable", request.solFeeLamports);
    if (sized?.ok && (!best || sized.equalQuantityMicro > best.equalQuantityMicro)) best = sized;
  }
  if (!best) return blocked(exhaustive ? "non_positive_surplus" : "search_incomplete", request.solFeeLamports);
  return { ...best, budgetMicro: request.budgetMicro, sizingCoverage: exhaustive ? "exhaustive" : "bounded" };
}

function sizeForQuantity(
  quoter: LegQuoter,
  quantity: bigint,
  budgetMicro: bigint,
  solFeeLamports: bigint,
  fixed: (LegQuote | undefined)[],
  remainingBudget: bigint,
): BasketEvaluation | "quote_failed" | null {
  const legs: LegQuote[] = [];
  for (const leg of [0, 1, 2] as const) {
    const found = fixed[leg] ?? minimalInput(quoter, leg, quantity, remainingBudget);
    if (found === "quote_failed") return "quote_failed";
    if (!found) return null;
    legs.push(found);
  }
  const triple = legs as [LegQuote, LegQuote, LegQuote];
  if (triple[0].input + triple[1].input + triple[2].input > budgetMicro) return null;
  const judged = evaluateFixedQuotes(triple, solFeeLamports);
  return judged.ok ? { ...judged, equalQuantityMicro: quantity } : judged;
}

function minimalInput(
  quoter: LegQuoter,
  leg: 0 | 1 | 2,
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

function min3(a: bigint, b: bigint, c: bigint): bigint {
  const ab = a < b ? a : b;
  return ab < c ? ab : c;
}
