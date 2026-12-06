import { legIndexes, supportedOutcomeCount } from "@paritypilot/domain";
import type { MarketAccount } from "@pm-amm/sdk";
import {
  DEFAULT_BUDGET_MICRO,
  evaluateBasket,
  groupQuoteFromEvaluation,
  type GroupQuote,
  type LegQuoter,
} from "@paritypilot/domain";
import { marketState, minOutput, quoteSwap } from "./pm-amm-helpers.js";

export function tryQuoteOutcomeBuy(
  market: object,
  inputMicro: bigint,
  nowUnix: number,
  strategy: "yes" | "no",
): { yesPrice: number; expectedOutputMicro: bigint; minimumOutputMicro: bigint; feeMicro: bigint } | null {
  if (inputMicro < 0n || inputMicro > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  try {
    const account = market as MarketAccount;
    const amountIn = Number(inputMicro);
    const state = marketState(account, nowUnix);
    if (!Number.isFinite(state.lEff) || state.lEff <= 0 || account.totalLpShares.isZero()) return null;
    const quoted = quoteSwap(account, strategy === "yes" ? "usdcToYes" : "usdcToNo", amountIn, nowUnix);
    const price = state.price;
    if (!Number.isSafeInteger(quoted.out) || !Number.isSafeInteger(quoted.fee) || quoted.out < 0 || quoted.fee < 0) return null;
    if (!Number.isFinite(price)) return null;
    return {
      yesPrice: price,
      expectedOutputMicro: BigInt(quoted.out),
      minimumOutputMicro: BigInt(minOutput(quoted)),
      feeMicro: BigInt(quoted.fee),
    };
  } catch {
    return null;
  }
}

export function tryQuoteUsdcToNo(market: object, inputMicro: bigint, nowUnix: number) {
  return tryQuoteOutcomeBuy(market, inputMicro, nowUnix, "no");
}

/** Quote every outcome with quoteSwap after accrual. This is not a simulation. */
export function quoteGroupMarkets(markets: readonly (object | null)[], nowUnix: number, budgetMicro = DEFAULT_BUDGET_MICRO): GroupQuote {
  const yesPrices = yesPriceList(markets, nowUnix);
  if (!yesPrices) {
    return groupQuoteFromEvaluation(
      { ok: false, eligible: false, reason: "missing_quote", solFeeLamports: 0n },
      budgetMicro,
      nowUnix,
      yesPrices,
    );
  }
  const legs = markets as object[], count = BigInt(legs.length);
  const quoter: LegQuoter = (leg, inputMicro) => {
    const quoted = tryQuoteUsdcToNo(legs[leg]!, inputMicro, nowUnix);
    if (!quoted) return { ok: false, reason: "unquotable" };
    return {
      ok: true,
      quote: {
        input: inputMicro,
        expectedOutput: quoted.expectedOutputMicro,
        minimumOutput: quoted.minimumOutputMicro,
        fee: quoted.feeMicro,
      },
    };
  };
  const evaluation = evaluateBasket(quoter, {
    legCount: legs.length,
    budgetMicro,
    quotedAtUnix: nowUnix,
    nowUnix,
    solFeeLamports: 0n,
  });
  // A negative opportunity can still be reviewed. Verify fill estimates independently of profitability.
  const liquidityVerified = budgetMicro >= count && legIndexes(legs.length).every(leg => {
    const spend = budgetMicro / count + (BigInt(leg) < budgetMicro % count ? 1n : 0n);
    const quote = quoter(leg, spend);
    return quote.ok && quote.quote.minimumOutput > 0n && quote.quote.expectedOutput >= quote.quote.minimumOutput;
  });
  return { ...groupQuoteFromEvaluation(evaluation, budgetMicro, nowUnix, yesPrices), liquidityVerified };
}

function yesPriceList(markets: readonly (object | null)[], nowUnix: number): number[] | null {
  if (!supportedOutcomeCount(markets.length)) return null;
  const prices: number[] = [];
  for (const market of markets) {
    if (!market) return null;
    try {
      const account = market as MarketAccount;
      const state = marketState(account, nowUnix);
      if (state.expired || state.resolved || account.startTs.toNumber() > nowUnix ||
          !Number.isFinite(state.lEff) || state.lEff <= 0 || account.totalLpShares.isZero() ||
          !Number.isFinite(state.price) || state.price < 0 || state.price > 1) return null;
      const price = state.price;
      prices.push(price);
    } catch {
      return null;
    }
  }
  return prices;
}
