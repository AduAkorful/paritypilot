import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_BUDGET_MICRO,
  compareByProtectedSurplus,
  displayedDrift,
  evaluateBasket,
  evaluateCompletion,
  evaluateFixedQuotes,
  type LegQuoter,
} from "../src/surplus.js";

const now = 1_700_000_000;

function linearQuoter(expectedNumerator: bigint, minimumNumerator: bigint): LegQuoter {
  return (_leg, input) => ({
    ok: true,
    quote: {
      input,
      expectedOutput: (input * expectedNumerator) / 100n,
      minimumOutput: (input * minimumNumerator) / 100n,
      fee: (input * 2n) / 100n,
    },
  });
}

const request = {
  legCount: 3,
  budgetMicro: 10_000_000n,
  quotedAtUnix: now,
  nowUnix: now,
  solFeeLamports: 15_000n,
};

test("drift is a display figure and not an eligibility flag", () => {
  const over = displayedDrift([0.4, 0.4, 0.4]);
  assert.equal(over.direction, "overround");
  assert.ok(over.drift > 0);
  const under = displayedDrift([0.2, 0.2, 0.2]);
  assert.equal(under.direction, "underround");
  const flat = displayedDrift([0.5, 0.3, 0.2]);
  assert.equal(flat.direction, "flat");
  assert.equal("eligible" in over, false);
});

test("a fair quote has no protected surplus at the preset budgets", () => {
  const quoter = linearQuoter(98n, 97n);
  for (const budgetMicro of [5_000_000n, 10_000_000n, 25_000_000n, MAX_BUDGET_MICRO]) {
    const result = evaluateBasket(quoter, { ...request, budgetMicro });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.reason, "search_incomplete");
  }
});

test("an overround quote is eligible on the protected surplus", () => {
  const result = evaluateBasket(linearQuoter(200n, 198n), request);
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.ok(result.protectedSurplusMicro > 0n);
    assert.equal(result.solFeeLamports, 15_000n);
    assert.ok(result.equalQuantityMicro > 0n);
    const spend = result.legs.reduce((sum, leg) => sum + leg.input, 0n);
    assert.ok(spend <= request.budgetMicro);
  }
});

test("positive optimistic surplus does not make a basket eligible", () => {
  const leg = {
    input: 3_000_000n,
    expectedOutput: 4_800_000n,
    minimumOutput: 4_200_000n,
    fee: 60_000n,
  };
  const evaluated = evaluateFixedQuotes([leg, leg, leg], 5_000n);
  assert.equal(evaluated.ok, false);
  if (!evaluated.ok) {
    assert.equal(evaluated.reason, "non_positive_surplus");
    assert.ok(evaluated.optimisticSurplusMicro > 0n);
  }
});

test("stale, missing, and unquotable quotes block entry", () => {
  const quoter = linearQuoter(200n, 198n);
  const stale = evaluateBasket(quoter, { ...request, nowUnix: now + 6 });
  assert.equal(stale.ok, false);
  if (!stale.ok) assert.equal(stale.reason, "stale_quote");

  const missing: LegQuoter = () => ({ ok: false, reason: "missing_quote" });
  const missingResult = evaluateBasket(missing, request);
  assert.equal(missingResult.ok, false);
  if (!missingResult.ok) assert.equal(missingResult.reason, "missing_quote");

  const unquotable: LegQuoter = () => ({ ok: false, reason: "unquotable" });
  const unquotableResult = evaluateBasket(unquotable, request);
  assert.equal(unquotableResult.ok, false);
  if (!unquotableResult.ok) assert.equal(unquotableResult.reason, "unquotable");
});

test("budgets outside 1 micro through 100 mUSDC are rejected", () => {
  const quoter = linearQuoter(200n, 198n);
  for (const budgetMicro of [0n, -1n, MAX_BUDGET_MICRO + 1n]) {
    const result = evaluateBasket(quoter, { ...request, budgetMicro });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.reason, "invalid_budget");
  }
});

test("ranking uses protected surplus and leaves SOL fees in lamports", () => {
  const lower = { protectedSurplusMicro: 10n, optimisticSurplusMicro: 500n };
  const higher = { protectedSurplusMicro: 40n, optimisticSurplusMicro: 1n };
  assert.deepEqual([lower, higher].sort(compareByProtectedSurplus), [higher, lower]);
  const result = evaluateBasket(linearQuoter(200n, 198n), request);
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.solFeeLamports, 15_000n);
    assert.equal(result.protectedSurplusMicro, result.protectedPayoutMicro - result.totalSpendMicro);
    assert.equal(
      result.cancellationPayoutMicro,
      result.legs[0].minimumOutput + result.legs[1].minimumOutput + result.legs[2].minimumOutput,
    );
  }
});


test("integer rounding does not make profitability a monotonic search predicate", () => {
  const result = evaluateBasket(linearQuoter(160n, 160n), { ...request, budgetMicro: 15n });
  assert.equal(result.ok, true);
  if (result.ok) { assert.equal(result.protectedSurplusMicro, 1n); assert.equal(result.sizingCoverage, "exhaustive"); }
});

test("large searches state their bounded coverage and reject future-dated quotes", () => {
  const result = evaluateBasket(linearQuoter(200n, 198n), request);
  assert.equal(result.ok, true); if (result.ok) assert.equal(result.sizingCoverage, "bounded");
  const future = evaluateBasket(linearQuoter(200n, 198n), { ...request, quotedAtUnix: now + 1 });
  assert.equal(future.ok, false); if (!future.ok) assert.equal(future.reason, "stale_quote");
});

test("malformed or interrupted leg quotes fail closed", () => {
  const wrongInput: LegQuoter = (_leg, input) => ({ ok: true, quote: { input: input - 1n, expectedOutput: 100n, minimumOutput: 90n, fee: 0n } });
  const result = evaluateBasket(wrongInput, request);
  assert.equal(result.ok, false); if (!result.ok) assert.equal(result.reason, "unquotable");
});

test("small monotonic quote curves match an exhaustive integer-budget oracle", () => {
  for (const numerator of [151n, 157n, 160n, 173n, 200n]) {
    for (let budget = 3n; budget <= 45n; budget++) {
      // Oracle: the equal quantity with the highest protected surplus; ties go to the larger quantity.
      let best = 0n, bestSurplus = 0n;
      for (let input = 1n; input * 3n <= budget; input++) {
        const output = input * numerator / 100n;
        const surplus = 2n * output - 3n * input;
        if (surplus > 0n && (surplus > bestSurplus || (surplus === bestSurplus && output > best))) { best = output; bestSurplus = surplus; }
      }
      const result = evaluateBasket(linearQuoter(numerator, numerator), { ...request, budgetMicro: budget });
      assert.equal(result.ok, best > 0n, `numerator ${numerator}, budget ${budget}`);
      if (result.ok) { assert.equal(result.equalQuantityMicro, best); assert.equal(result.protectedSurplusMicro, bestSurplus); }
    }
  }
});

test("remaining sizing preserves the reconciled purchase and spends only the remaining budget", () => {
  const linear = linearQuoter(200n, 198n);
  const spent = 2_700_000n;
  const acquired = 5_250_000n;
  const result = evaluateBasket((leg, input) => {
    assert.notEqual(leg, 0);
    assert.ok(input <= request.budgetMicro - spent);
    return linear(leg, input);
  }, { ...request, reconciledLegs: [{ spent, acquired }] });
  assert.ok(result.ok);
  assert.equal(result.legs[0].input, spent);
  assert.equal(result.legs[0].minimumOutput, acquired);
  assert.equal(result.legs[0].expectedOutput, acquired);
  assert.ok(result.legs[1].input + result.legs[2].input <= request.budgetMicro - spent);
  assert.ok(result.protectedSurplusMicro > 0n);
});

/** NO legs with price impact: each extra micro-unit buys less, so surplus rises then falls with size. */
function impactQuoter(rates: [bigint, bigint, bigint], depth: bigint): LegQuoter {
  return (leg, input) => {
    const expectedOutput = input * rates[leg] * depth / (100n * (depth + input));
    return { ok: true, quote: { input, expectedOutput, minimumOutput: expectedOutput * 99n / 100n, fee: 0n } };
  };
}

function bruteForceBest(quoter: LegQuoter, budget: bigint, maxQuantity: bigint, samples: bigint) {
  const cheapest = (leg: 0 | 1 | 2, target: bigint) => {
    let lo = 1n, hi = budget, found: bigint | null = null, out = 0n;
    while (lo <= hi) {
      const mid = (lo + hi) / 2n, q = quoter(leg, mid);
      if (q.ok && q.quote.minimumOutput >= target) { found = mid; out = q.quote.minimumOutput; hi = mid - 1n; } else lo = mid + 1n;
    }
    return found === null ? null : { input: found, out };
  };
  let best = 0n;
  for (let i = 1n; i <= samples; i++) {
    const target = maxQuantity * i / samples;
    const legs = ([0, 1, 2] as const).map(leg => cheapest(leg, target));
    if (legs.some(leg => !leg)) continue;
    const spend = legs.reduce((sum, leg) => sum + leg!.input, 0n);
    if (spend > budget) continue;
    const outs = legs.map(leg => leg!.out).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const surplus = outs[0]! + outs[1]! - spend;
    if (surplus > best) best = surplus;
  }
  return best;
}

test("sizing picks the surplus peak under price impact, not the largest profitable size", () => {
  const quoter = impactQuoter([168n, 160n, 158n], 4_000_000n);
  const result = evaluateBasket(quoter, { ...request, budgetMicro: 25_000_000n });
  assert.ok(result.ok);
  const oracle = bruteForceBest(quoter, 25_000_000n, 8_000_000n, 400n);
  assert.ok(result.protectedSurplusMicro >= oracle, `search ${result.protectedSurplusMicro} < grid ${oracle}`);
});

test("raising the budget never hides or shrinks an opportunity", () => {
  // A narrow profitable band: thin depth makes surplus positive only for small sizes.
  const quoter = impactQuoter([158n, 156n, 155n], 300_000n);
  let previous = 0n;
  for (const budgetMicro of [2_000_000n, 5_000_000n, 10_000_000n, 25_000_000n, 100_000_000n]) {
    const result = evaluateBasket(quoter, { ...request, budgetMicro });
    assert.ok(result.ok, `budget ${budgetMicro} should stay eligible`);
    assert.ok(result.protectedSurplusMicro >= previous - 5n, `budget ${budgetMicro} lost surplus`);
    previous = result.protectedSurplusMicro;
  }
});

test("a partly filled basket can be finished at a shown loss that beats stopping", () => {
  // First NO leg filled at par; the remaining legs now cost about 0.505 per guaranteed unit.
  const quoter = linearQuoter(200n, 198n);
  const request = { ...request20(), reconciledLegs: [{ spent: 5_000_000n, acquired: 5_000_000n }] };
  const strict = evaluateBasket(quoter, request);
  assert.equal(strict.ok, false, "the strict positive-surplus path refuses");
  const completion = evaluateCompletion(quoter, request);
  assert.ok(completion.ok);
  assert.equal(completion.worstIfStoppedMicro, -5_000_000n, "holding one NO leg can lose everything spent on it");
  assert.ok(completion.lockedLossMicro > 0n && completion.lockedLossMicro < 100_000n, `locked loss ${completion.lockedLossMicro}`);
  assert.equal(completion.protectedSurplusMicro, -completion.lockedLossMicro);
  assert.equal(completion.legs[0].input, 5_000_000n);
  assert.ok(completion.legs[1].minimumOutput >= 5_000_000n && completion.legs[2].minimumOutput >= 5_000_000n);
});

test("completion is refused when finishing would lose more than stopping", () => {
  // Remaining legs are so expensive that finishing guarantees a worse result than the held leg's worst case.
  const quoter: LegQuoter = (_leg, input) => ({ ok: true, quote: { input, expectedOutput: input / 4n, minimumOutput: input / 4n, fee: 0n } });
  const completion = evaluateCompletion(quoter, { ...request20(), reconciledLegs: [{ spent: 1_000_000n, acquired: 1_000_000n }] });
  assert.equal(completion.ok, false);
});

test("completion requires a reconciled leg", () => {
  assert.equal(evaluateCompletion(linearQuoter(200n, 198n), request20()).ok, false);
});

function request20() {
  return { legCount: 3, budgetMicro: 20_000_000n, quotedAtUnix: now, nowUnix: now, solFeeLamports: 0n };
}
