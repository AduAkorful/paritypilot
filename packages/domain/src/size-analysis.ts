import { evaluateBasket, MAX_BUDGET_MICRO, type LegQuote, type LegQuoter } from "./surplus.js";
import { calculateStrategyPayouts } from "./exposure.js";
import { searchBestQuantity } from "./quantity-search.js";
import { supportedOutcomeCount } from "./outcomes.js";
export type Strategy = "no" | "yes";
export type Scenario = { budgetMicro: string; strategy: Strategy; status: "estimate" | "unavailable"; reason?: string; inputMicro?: string; protectedPayoutMicro?: string; protectedSurplusMicro?: string; optimisticPayoutMicro?: string; optimisticSurplusMicro?: string; cancellationPayoutMicro?: string; protectedReturnBps?: string; allocations?: Array<{ inputMicro: string; expectedOutputMicro: string; minimumOutputMicro: string; feeMicro: string }>; coverage?: string; baseline?: { inputMicro: string; protectedPayoutMicro: string; protectedSurplusMicro: string }; optimizationNote?: string };
/** Independent candidate budgets against one observation; values cannot be added. */
export function compareBasketSizes(quoter: (strategy: Strategy) => LegQuoter, legCount: number, budgets: readonly bigint[], strategy: Strategy, quotedAtUnix: number, nowUnix: number, committed: readonly LegQuote[] = []): Scenario[] {
  if (!Array.isArray(budgets) || budgets.length < 1 || budgets.length > 4 || new Set(budgets.map(String)).size !== budgets.length || budgets.some(b => b < BigInt(legCount) || b > MAX_BUDGET_MICRO) || !["no", "yes"].includes(strategy) || !supportedOutcomeCount(legCount)) throw new Error("Choose one to four distinct budgets, each at least one micro-mUSDC per outcome and at most 100 mUSDC");
  if (!Number.isSafeInteger(quotedAtUnix) || !Number.isSafeInteger(nowUnix) || quotedAtUnix > nowUnix || nowUnix - quotedAtUnix > 5) throw new Error("Quote observation expired");
  return budgets.map(budget => {
    const base = { budgetMicro: budget.toString(), strategy };
    if (strategy === "no") {
      const result = evaluateBasket(quoter("no"), { legCount, budgetMicro: budget, quotedAtUnix, nowUnix, solFeeLamports: 0n });
      if (!result.ok) return { ...base, status: "unavailable" as const, reason: result.reason };
      return { ...base, status: "estimate" as const, inputMicro: result.totalSpendMicro.toString(), protectedPayoutMicro: result.protectedPayoutMicro.toString(), protectedSurplusMicro: result.protectedSurplusMicro.toString(), optimisticPayoutMicro: result.optimisticPayoutMicro.toString(), optimisticSurplusMicro: result.optimisticSurplusMicro.toString(), cancellationPayoutMicro: result.cancellationPayoutMicro.toString(), protectedReturnBps: (result.protectedSurplusMicro * 10_000n / result.totalSpendMicro).toString(), allocations: result.legs.map(formatLeg), coverage: result.sizingCoverage };
    }
    const unusedBudget = budget - committed.reduce((sum, leg) => sum + leg.input, 0n);
    const missing = legCount - committed.length;
    if (missing < 1 || unusedBudget < BigInt(missing) || committed.some(leg => !validQuote(leg, leg.input) || leg.minimumOutput <= 0n)) {
      return { ...base, status: "unavailable", reason: "invalid_budget" };
    }
    const quote = quoter("yes"), quotient = unusedBudget / BigInt(missing), remainder = Number(unusedBudget % BigInt(missing));
    const baseline: LegQuote[] = [];
    for (let i = 0; i < legCount; i++) {
      const fixed = committed[i];
      if (fixed) { baseline.push(fixed); continue; }
      const input = quotient + (i - committed.length < remainder ? 1n : 0n), result = quote(i, input);
      if (!result.ok || !validQuote(result.quote, input)) return { ...base, status: "unavailable" as const, reason: result.ok ? "unquotable" : result.reason };
      baseline.push(result.quote);
    }
    const baselineValue = yesValue(baseline), equalSpend = { inputMicro: baselineValue.spend.toString(), protectedPayoutMicro: baselineValue.minimum.toString(), protectedSurplusMicro: baselineValue.protectedSurplus.toString() };
    let best = baseline, bestValue = baselineValue;
    const minimumInput = (leg: number, target: bigint): LegQuote | null | "quote_failed" => {
      const fixed = committed[leg];
      if (fixed) return fixed.minimumOutput >= target ? fixed : null;
      let low = 1n, high = unusedBudget, found: LegQuote | null = null;
      while (low <= high) {
        const mid = (low + high) / 2n, result = quote(leg, mid);
        if (!result.ok || !validQuote(result.quote, mid)) return "quote_failed";
        if (result.quote.minimumOutput >= target) { found = result.quote; high = mid - 1n; } else low = mid + 1n;
      }
      return found;
    };
    const size = (target: bigint): LegQuote[] | null | "quote_failed" => {
      const found: LegQuote[] = [];
      for (let i = 0; i < legCount; i++) { const leg = minimumInput(i, target); if (leg === "quote_failed") return leg; if (!leg) return null; found.push(leg); }
      return found.reduce((sum, leg) => sum + leg.input, 0n) <= budget ? found : null;
    };
    let upper: bigint | null = null, failed = false;
    for (let i = 0; i < legCount; i++) {
      const fixed = committed[i];
      const result = fixed ? { ok: true as const, quote: fixed } : quote(i, unusedBudget);
      if (!result.ok || !validQuote(result.quote, fixed?.input ?? unusedBudget)) { failed = true; break; }
      upper = upper === null || result.quote.minimumOutput < upper ? result.quote.minimumOutput : upper;
    }
    let lo = 1n, hi = upper ?? 0n, feasible = 0n;
    while (!failed && lo <= hi) {
      const mid = (lo + hi) / 2n, found = size(mid);
      if (found === "quote_failed") { failed = true; break; }
      if (found) { feasible = mid; lo = mid + 1n; } else hi = mid - 1n;
    }
    const search = failed ? "quote_failed" as const : searchBestQuantity(feasible, target => {
      const found = size(target);
      return found === "quote_failed" || found === null ? found : { surplus: yesValue(found).protectedSurplus, value: found };
    }, (a, b) => {
      const left = yesValue(a.value), right = yesValue(b.value);
      return left.minimum > right.minimum || (left.minimum === right.minimum && left.spend < right.spend);
    });
    if (search === "quote_failed") failed = true;
    const exhaustive = search !== "quote_failed" && search.exhaustive;
    if (search !== "quote_failed" && search.best) {
      const value = yesValue(search.best.value);
      if (value.protectedSurplus > bestValue.protectedSurplus || (value.protectedSurplus === bestValue.protectedSurplus && (value.minimum > bestValue.minimum || (value.minimum === bestValue.minimum && value.spend < bestValue.spend)))) { best = search.best.value; bestValue = value; }
    }
    // If any search quote was unavailable, expose only the independently verified baseline.
    if (failed) { best = baseline; bestValue = baselineValue; }
    return { ...base, status: "estimate" as const, inputMicro: bestValue.spend.toString(), protectedPayoutMicro: bestValue.minimum.toString(), protectedSurplusMicro: bestValue.protectedSurplus.toString(), optimisticPayoutMicro: bestValue.expected.toString(), optimisticSurplusMicro: bestValue.optimisticSurplus.toString(), allocations: best.map(formatLeg), coverage: failed ? "equal_spend_only" : exhaustive ? "exhaustive_equal_quantity" : "bounded_equal_quantity", baseline: equalSpend, ...(failed ? { optimizationNote: "A search quote was unavailable; showing equal-spend baseline only." } : !exhaustive ? { optimizationNote: "Sizes were searched around the best region found; nearby sizes may differ slightly." } : {}) };

  });
}
function validQuote(q: LegQuote, input: bigint): boolean { return q.input === input && q.input > 0n && q.fee >= 0n && q.minimumOutput >= 0n && q.expectedOutput >= q.minimumOutput; }
/** Normal resolution pays only the winning YES leg. Cancellation is intentionally not inferred. */
function yesValue(legs: LegQuote[]) {
  const spend = legs.reduce((sum,l) => sum+l.input,0n);
  const quantities = (field: "minimumOutput" | "expectedOutput") => legs.map((leg, index) => ({ market: String(index), yesTokens: leg[field], noTokens: null }));
  const minimum = calculateStrategyPayouts(quantities("minimumOutput"), "yes").lowestPayoutMicro!;
  const expected = calculateStrategyPayouts(quantities("expectedOutput"), "yes").lowestPayoutMicro!;
  return { spend, minimum, expected, protectedSurplus: minimum-spend, optimisticSurplus: expected-spend };
}
function formatLeg(l: LegQuote) { return { inputMicro: l.input.toString(), expectedOutputMicro: l.expectedOutput.toString(), minimumOutputMicro: l.minimumOutput.toString(), feeMicro: l.fee.toString() }; }
/** Select only from returned scenarios, using protected surplus, never optimistic surplus. */
export function bestTestedScenario(scenarios: readonly Scenario[]): Scenario | null {
  return scenarios.filter(s => s.status === "estimate" && s.protectedSurplusMicro !== undefined && /^-?\d+$/.test(s.protectedSurplusMicro) && BigInt(s.protectedSurplusMicro) > 0n).reduce<Scenario | null>((best, candidate) => best === null || BigInt(candidate.protectedSurplusMicro!) > BigInt(best.protectedSurplusMicro!) ? candidate : best, null);
}
