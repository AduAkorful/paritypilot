import { SCANNER_MAX_AGE_SECONDS } from "./catalog.js";
import {
  QUOTE_MAX_AGE_SECONDS,
  compareByProtectedSurplus,
  displayedDrift,
  type BasketEvaluation,
} from "./surplus.js";

/** A quote snapshot. Amounts are integer micro-unit strings so they survive JSON. */
export type GroupQuote = {
  budgetMicro: string;
  strategy?: "yes" | "no";
  sizingCoverage?: "exhaustive" | "bounded" | null;
  quotedAtUnix: number;
  observationSlot?: string;
  liquidityVerified?: boolean;
  eligible: boolean;
  reason: string | null;
  spendMicro?: string | null;
  protectedPayoutMicro?: string | null;
  protectedSurplusMicro: string | null;
  optimisticSurplusMicro: string | null;
  protectedReturnBps?: string | null;
  yesPrices: [number, number, number] | null;
  yesPriceSum: number | null;
  drift: number | null;
  solFeeLamports: "0" | null; // Older stored snapshots used "0" with the explicit unmeasured note.
  solFeeNote: "not measured";
  /** A quote has not been checked against a simulation. */
  simulated: false;
};

export function groupQuoteFromEvaluation(
  evaluation: BasketEvaluation & { optimisticSurplusMicro?: bigint },
  budgetMicro: bigint,
  quotedAtUnix: number,
  yesPrices: [number, number, number] | null,
): GroupQuote {
  const drift = yesPrices ? displayedDrift(yesPrices) : null;
  return {
    budgetMicro: budgetMicro.toString(),
    sizingCoverage: evaluation.ok ? evaluation.sizingCoverage ?? null : null,
    quotedAtUnix,
    eligible: evaluation.eligible,
    reason: evaluation.ok ? null : evaluation.reason,
    spendMicro: evaluation.ok ? evaluation.totalSpendMicro.toString() : null,
    protectedPayoutMicro: evaluation.ok ? evaluation.protectedPayoutMicro.toString() : null,
    protectedSurplusMicro: evaluation.ok ? evaluation.protectedSurplusMicro.toString() : null,
    optimisticSurplusMicro:
      evaluation.optimisticSurplusMicro === undefined ? null : evaluation.optimisticSurplusMicro.toString(),
    protectedReturnBps: evaluation.ok && evaluation.totalSpendMicro > 0n ? (evaluation.protectedSurplusMicro * 10_000n / evaluation.totalSpendMicro).toString() : null,
    yesPrices,
    yesPriceSum: drift?.sum ?? null,
    drift: drift?.drift ?? null,
    solFeeLamports: null,
    solFeeNote: "not measured",
    simulated: false,
  };
}

export function rankFreshQuotes<T extends { integrityOk: boolean; quote: GroupQuote | null }>(
  rows: readonly T[],
  nowUnix: number,
  maxAgeSeconds: number = SCANNER_MAX_AGE_SECONDS,
): T[] {
  return rows
    .filter((row) => {
      const quote = row.quote;
      if (!row.integrityOk || !quote?.eligible || quote.protectedSurplusMicro === null) return false;
      const age = nowUnix - quote.quotedAtUnix;
      if (!/^[0-9]+$/.test(quote.protectedSurplusMicro) || BigInt(quote.protectedSurplusMicro) <= 0n) return false;
      return age >= 0 && age <= maxAgeSeconds;
    })
    .sort((a, b) =>
      compareByProtectedSurplus(
        { protectedSurplusMicro: BigInt(a.quote!.protectedSurplusMicro!) },
        { protectedSurplusMicro: BigInt(b.quote!.protectedSurplusMicro!) },
      ),
    );
}
