import { MUSDC_DECIMALS, type TokenAmount } from "./types.js";
import { musdc } from "./surplus.js";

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
  outcomes: [OutcomeExposure, OutcomeExposure, OutcomeExposure];
  worstEstimatedPayout: TokenAmount | null;
  remainingCost: TokenAmount | null;
};

/**
 * Conditional normal-resolution payout for basket-attributed NO holdings.
 * Inputs must come from reconciled holdings and allocated remaining cost basis;
 * this does not discover balances, establish resolution, or calculate realized P&L.
 * SOL fees and hypothetical cancellation payouts are outside this calculation.
 */
export function calculateBasketExposure(legs: [ExposureLeg, ExposureLeg, ExposureLeg], strategy: "yes" | "no" = "no"): BasketExposure {
  if (legs.some((leg) => !leg.market) || new Set(legs.map((leg) => leg.market)).size !== 3) throw new Error("Expected three distinct markets");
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
  }) as BasketExposure["outcomes"];
  const worst = payouts.every((payout) => payout !== null)
    ? payouts.reduce<bigint | null>((lowest, payout) => lowest === null || payout! < lowest ? payout : lowest, null)
    : null;
  return { strategy, outcomes, worstEstimatedPayout: worst === null ? null : musdc(worst), remainingCost: cost === null ? null : musdc(cost) };
}

/** Conditional normal-resolution payout for quotes, partial fills, and reconciled holdings. */
export function calculateStrategyPayouts(legs: readonly { market: string; yesTokens: bigint | null; noTokens: bigint | null }[], strategy: "yes" | "no") {
  if (legs.length !== 3 || legs.some(leg => !leg.market) || new Set(legs.map(leg => leg.market)).size !== 3) throw new Error("Expected three distinct markets");
  for (const leg of legs) for (const amount of [leg.yesTokens, leg.noTokens]) if (amount !== null && (typeof amount !== "bigint" || amount < 0n)) throw new Error("Expected non-negative token quantities");
  const outcomes = legs.map((leg, winningIndex) => {
    const amounts = strategy === "yes" ? [leg.yesTokens] : legs.filter((_, index) => index !== winningIndex).map(row => row.noTokens);
    return { winningMarket: leg.market, estimatedPayoutMicro: amounts.every(amount => amount !== null) ? amounts.reduce<bigint>((sum, amount) => sum + amount!, 0n) : null };
  }) as [{ winningMarket: string; estimatedPayoutMicro: bigint | null }, { winningMarket: string; estimatedPayoutMicro: bigint | null }, { winningMarket: string; estimatedPayoutMicro: bigint | null }];
  const known = outcomes.map(outcome => outcome.estimatedPayoutMicro);
  const lowest = known.every(value => value !== null) ? known.reduce<bigint>((min, value) => value! < min ? value! : min, known[0]!) : null;
  return { strategy, outcomes, lowestPayoutMicro: lowest };
}

function checkAmount(value: TokenAmount | null): void {
  if (value && (typeof value.amount !== "bigint" || value.amount < 0n || value.decimals !== MUSDC_DECIMALS)) throw new Error("Expected a non-negative six-decimal amount");
}

/** Show normal-resolution exposure if trading stops after the first or second minimum fill. */
export function minimumFillExposure(legs: readonly { market: string; minimumOutputMicro: string; inputMicro: string }[], strategy: "yes" | "no" = "no") {
  if (legs.length !== 3 || legs.some(leg => !/^\d+$/.test(leg.minimumOutputMicro) || !/^\d+$/.test(leg.inputMicro))) {
    throw new Error("Expected three exact quote allocations");
  }
  return ([1, 2] as const).map(count => calculateBasketExposure(legs.map((leg, index) => ({
    market: leg.market,
    noTokens: { amount: index < count ? BigInt(leg.minimumOutputMicro) : 0n, decimals: MUSDC_DECIMALS, symbol: "OUTCOME" },
    remainingCost: musdc(index < count ? BigInt(leg.inputMicro) : 0n),
    yesTokens: strategy === "yes" && index < count ? { amount: BigInt(leg.minimumOutputMicro), decimals: MUSDC_DECIMALS, symbol: "YES" } : strategy === "yes" ? { amount: 0n, decimals: MUSDC_DECIMALS, symbol: "YES" } : null,
  })) as [ExposureLeg, ExposureLeg, ExposureLeg], strategy));
}
