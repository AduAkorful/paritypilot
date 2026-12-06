import { MUSDC_DECIMALS, type TokenAmount } from "./types.js";
import { musdc } from "./surplus.js";
import { supportedOutcomeCount } from "./outcomes.js";

/** Null means the relevant holding or cost basis has not been established. */
export type ExposureLeg = {
  market: string;
  yesTokens?: TokenAmount | null;
  noTokens: TokenAmount | null;
  remainingCost: TokenAmount | null;
};
export type OutcomeExposure = {
  winningMarket: string;
  estimatedPayout: TokenAmount | null;
  estimatedCollateralResult: TokenAmount | null;
};
export type BasketExposure = {
  strategy: "yes" | "no";
  /** One entry per outcome, in the market's order. */
  outcomes: OutcomeExposure[];
  worstEstimatedPayout: TokenAmount | null;
  remainingCost: TokenAmount | null;
};

/**
 * Conditional normal-resolution payout for basket-attributed NO holdings.
 * Inputs must come from reconciled holdings and allocated remaining cost basis;
 * this does not discover balances, establish resolution, or calculate realized P&L.
 * SOL fees and hypothetical cancellation payouts are outside this calculation.
 */
export function calculateBasketExposure(legs: readonly ExposureLeg[], strategy: "yes" | "no" = "no"): BasketExposure {
  if (!supportedOutcomeCount(legs.length) || legs.some((leg) => !leg.market) || new Set(legs.map((leg) => leg.market)).size !== legs.length) throw new Error("Expected distinct markets, one per outcome");
  for (const leg of legs) {
    checkAmount(leg.noTokens);
    checkAmount(leg.yesTokens ?? null);
    checkAmount(leg.remainingCost);
    if (leg.remainingCost && leg.remainingCost.symbol !== "mUSDC") throw new Error("Cost basis must be mUSDC");
  }
  const costs = legs.map((leg) => leg.remainingCost?.amount ?? null);
  const cost = costs.every((amount) => amount !== null) ? costs.reduce<bigint>((sum, amount) => sum + amount!, 0n) : null;
  const payouts = calculateStrategyPayouts(legs.map(leg => ({
    market: leg.market,
    yesTokens: leg.yesTokens?.amount ?? null,
    noTokens: leg.noTokens?.amount ?? null,
  })), strategy).outcomes.map(outcome => outcome.estimatedPayoutMicro);
  const outcomes = legs.map((leg, index) => {
    const payout = payouts[index]!;
    return {
      winningMarket: leg.market,
      estimatedPayout: payout === null ? null : musdc(payout),
      estimatedCollateralResult: payout === null || cost === null ? null : musdc(payout - cost),
    };
  });
  const worst = payouts.every((payout) => payout !== null)
    ? payouts.reduce<bigint | null>((lowest, payout) => lowest === null || payout! < lowest ? payout : lowest, null)
    : null;
  return { strategy, outcomes, worstEstimatedPayout: worst === null ? null : musdc(worst), remainingCost: cost === null ? null : musdc(cost) };
}

/** Conditional normal-resolution payout for quotes, partial fills, and reconciled holdings. */
export function calculateStrategyPayouts(legs: readonly { market: string; yesTokens: bigint | null; noTokens: bigint | null }[], strategy: "yes" | "no") {
  if (!supportedOutcomeCount(legs.length) || legs.some(leg => !leg.market) || new Set(legs.map(leg => leg.market)).size !== legs.length) throw new Error("Expected distinct markets, one per outcome");
  for (const leg of legs) for (const amount of [leg.yesTokens, leg.noTokens]) if (amount !== null && (typeof amount !== "bigint" || amount < 0n)) throw new Error("Expected non-negative token quantities");
  const outcomes = legs.map((leg, winningIndex) => {
    const amounts = strategy === "yes" ? [leg.yesTokens] : legs.filter((_, index) => index !== winningIndex).map(row => row.noTokens);
    return { winningMarket: leg.market, estimatedPayoutMicro: amounts.every(amount => amount !== null) ? amounts.reduce<bigint>((sum, amount) => sum + amount!, 0n) : null };
  });
  const known = outcomes.map(outcome => outcome.estimatedPayoutMicro);
  const lowest = known.every(value => value !== null) ? known.reduce<bigint>((min, value) => value! < min ? value! : min, known[0]!) : null;
  return { strategy, outcomes, lowestPayoutMicro: lowest };
}

function checkAmount(value: TokenAmount | null): void {
  if (value && (typeof value.amount !== "bigint" || value.amount < 0n || value.decimals !== MUSDC_DECIMALS)) throw new Error("Expected a non-negative six-decimal amount");
}

/** Show normal-resolution exposure if trading stops after each minimum fill short of the last. */
export function minimumFillExposure(legs: readonly { market: string; minimumOutputMicro: string; inputMicro: string }[], strategy: "yes" | "no" = "no") {
  if (!supportedOutcomeCount(legs.length) || legs.some(leg => !/^\d+$/.test(leg.minimumOutputMicro) || !/^\d+$/.test(leg.inputMicro))) {
    throw new Error("Expected one exact quote allocation per outcome");
  }
  return Array.from({ length: legs.length - 1 }, (_, index) => index + 1).map(count => calculateBasketExposure(legs.map((leg, index) => ({
    market: leg.market,
    noTokens: { amount: index < count ? BigInt(leg.minimumOutputMicro) : 0n, decimals: MUSDC_DECIMALS, symbol: "OUTCOME" },
    remainingCost: musdc(index < count ? BigInt(leg.inputMicro) : 0n),
    yesTokens: strategy === "yes" && index < count ? { amount: BigInt(leg.minimumOutputMicro), decimals: MUSDC_DECIMALS, symbol: "YES" } : strategy === "yes" ? { amount: 0n, decimals: MUSDC_DECIMALS, symbol: "YES" } : null,
  })), strategy));
}
