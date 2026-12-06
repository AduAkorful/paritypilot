import assert from "node:assert/strict";
import test from "node:test";
import { calculateBasketExposure, calculateStrategyPayouts, minimumFillExposure } from "../src/exposure.js";
import { createManualBasket, manualBasketLegs, manualBasketStatus, transitionManualBasket } from "../src/manual-execution.js";
import { MAX_OUTCOMES, MIN_OUTCOMES, legIndexes, supportedOutcomeCount } from "../src/outcomes.js";
import { compareBasketSizes } from "../src/size-analysis.js";
import { evaluateBasket, evaluateCompletion, evaluateFixedQuotes, protectedPayout, type LegQuoter } from "../src/surplus.js";

const counts = legIndexes(MAX_OUTCOMES + 1).filter(supportedOutcomeCount);
const now = 1_800_000_000;

/** Every outcome sells its token at the same flat price: `perDollar` tokens for each dollar, no fee. */
const flat = (perDollarMilli: bigint): LegQuoter => (_, input) => {
  const output = input * perDollarMilli / 1000n;
  return { ok: true, quote: { input, expectedOutput: output, minimumOutput: output, fee: 0n } };
};

test("two to eight outcomes are supported and nothing outside that", () => {
  assert.deepEqual(counts, [2, 3, 4, 5, 6, 7, 8]);
  assert.equal(MIN_OUTCOMES, 2);
  for (const count of [0, 1, 9, 32, 2.5, Number.NaN]) assert.equal(supportedOutcomeCount(count), false);
});

test("NO on every outcome pays every holding but the winner's, whichever outcome wins", () => {
  for (const count of counts) {
    const held = legIndexes(count).map(leg => BigInt(1_000_000 + leg * 137_000));
    const byWinner = legIndexes(count).map(winner => held.reduce((sum, amount, leg) => leg === winner ? sum : sum + amount, 0n));
    const worst = byWinner.reduce((min, value) => value < min ? value : min);
    assert.equal(protectedPayout(...held), worst, `${count} outcomes`);
    const payouts = calculateStrategyPayouts(held.map((noTokens, leg) => ({ market: `m${leg}`, yesTokens: null, noTokens })), "no");
    assert.deepEqual(payouts.outcomes.map(outcome => outcome.estimatedPayoutMicro), byWinner);
    assert.equal(payouts.lowestPayoutMicro, worst);
  }
});

test("YES on every outcome pays only the winner's holding", () => {
  for (const count of counts) {
    const held = legIndexes(count).map(leg => BigInt(2_000_000 - leg * 90_000));
    const payouts = calculateStrategyPayouts(held.map((yesTokens, leg) => ({ market: `m${leg}`, yesTokens, noTokens: null })), "yes");
    assert.deepEqual(payouts.outcomes.map(outcome => outcome.estimatedPayoutMicro), held);
    assert.equal(payouts.lowestPayoutMicro, held.at(-1));
  }
});

test("a NO basket profits exactly when the NO prices add up to less than one fewer than the outcomes", () => {
  for (const count of counts) {
    // Equal quantity q on each outcome costs count × q × price and pays (count − 1) × q.
    // Break-even price is (count − 1) / count, so tokens per dollar at break-even is count / (count − 1).
    const breakEvenMilli = BigInt(Math.round(1000 * count / (count - 1)));
    const cheap = evaluateBasket(flat(breakEvenMilli + 60n), { legCount: count, budgetMicro: 12_000_000n, quotedAtUnix: now, nowUnix: now, solFeeLamports: 0n });
    assert.equal(cheap.ok, true, `${count} outcomes, cheap NO`);
    if (!cheap.ok) continue;
    assert.equal(cheap.legs.length, count);
    assert.ok(cheap.totalSpendMicro <= 12_000_000n);
    assert.equal(cheap.protectedPayoutMicro, protectedPayout(...cheap.legs.map(leg => leg.minimumOutput)));
    assert.equal(cheap.protectedSurplusMicro, cheap.protectedPayoutMicro - cheap.totalSpendMicro);
    assert.ok(cheap.protectedSurplusMicro > 0n);
    // Cancellation settles every outcome NO, so every holding pays.
    assert.equal(cheap.cancellationPayoutMicro, cheap.legs.reduce((sum, leg) => sum + leg.minimumOutput, 0n));
    assert.ok(cheap.cancellationPayoutMicro > cheap.protectedPayoutMicro);

    const dear = evaluateBasket(flat(breakEvenMilli - 60n), { legCount: count, budgetMicro: 12_000_000n, quotedAtUnix: now, nowUnix: now, solFeeLamports: 0n });
    assert.equal(dear.ok, false, `${count} outcomes, dear NO`);
  }
});

test("fixed quotes are judged over however many outcomes they cover", () => {
  for (const count of counts) {
    const legs = legIndexes(count).map(() => ({ input: 1_000_000n, expectedOutput: 1_500_000n, minimumOutput: 1_400_000n, fee: 0n }));
    const result = evaluateFixedQuotes(legs, 0n);
    const expected = 1_400_000n * BigInt(count - 1) - 1_000_000n * BigInt(count);
    assert.equal(result.ok ? result.protectedSurplusMicro : null, expected > 0n ? expected : null, `${count} outcomes`);
  }
});

test("a YES basket sized over N outcomes is worth its smallest holding", () => {
  for (const count of counts) {
    const perDollarMilli = BigInt(count) * 1000n + 400n; // each YES costs a little under 1 / count
    const [scenario] = compareBasketSizes(() => flat(perDollarMilli), count, [8_000_000n], "yes", now, now);
    assert.equal(scenario?.status, "estimate", `${count} outcomes`);
    assert.equal(scenario?.allocations?.length, count);
    const lowest = scenario!.allocations!.map(leg => BigInt(leg.minimumOutputMicro)).reduce((min, value) => value < min ? value : min);
    assert.equal(scenario?.protectedPayoutMicro, lowest.toString());
    assert.ok(BigInt(scenario!.protectedSurplusMicro!) > 0n);
    const [no] = compareBasketSizes(() => flat(BigInt(Math.round(1000 * count / (count - 1))) + 60n), count, [8_000_000n], "no", now, now);
    assert.equal(no?.allocations?.length, count);
  }
  assert.throws(() => compareBasketSizes(() => flat(1000n), 9, [8_000_000n], "yes", now, now));
  assert.throws(() => compareBasketSizes(() => flat(1000n), 4, [3n], "yes", now, now));
});

test("a part-bought NO basket can be finished from any number of outcomes already held", () => {
  for (const count of counts) {
    const perDollarMilli = BigInt(Math.round(1000 * count / (count - 1))) + 60n;
    for (let held = 1; held < count; held++) {
      const reconciledLegs = legIndexes(held).map(() => ({ spent: 1_000_000n, acquired: 1_000_000n * perDollarMilli / 1000n }));
      const done = evaluateCompletion(flat(perDollarMilli), { legCount: count, budgetMicro: BigInt(count) * 1_000_000n, quotedAtUnix: now, nowUnix: now, solFeeLamports: 0n, reconciledLegs });
      assert.equal(done.ok, true, `${held} of ${count}`);
      if (!done.ok) continue;
      assert.equal(done.legs.length, count);
      assert.deepEqual(done.legs.slice(0, held).map(leg => leg.input), reconciledLegs.map(leg => leg.spent));
      // Stopping with NO on some outcomes only: the worst case is that one of them wins.
      const stopPayout = reconciledLegs.slice(1).reduce((sum, leg) => sum + leg.acquired, 0n);
      assert.equal(done.worstIfStoppedMicro, stopPayout - BigInt(held) * 1_000_000n);
      assert.ok(done.protectedSurplusMicro > done.worstIfStoppedMicro);
    }
    const all = legIndexes(count).map(() => ({ spent: 1_000_000n, acquired: 1_200_000n }));
    assert.equal(evaluateCompletion(flat(perDollarMilli), { legCount: count, budgetMicro: 100_000_000n, quotedAtUnix: now, nowUnix: now, solFeeLamports: 0n, reconciledLegs: all }).ok, false);
  }
});

test("exposure tables have one row per outcome and one part-bought example per buy short of the last", () => {
  for (const count of counts) {
    const quotes = legIndexes(count).map(leg => ({ market: `m${leg}`, minimumOutputMicro: "1300000", inputMicro: "1000000" }));
    const partial = minimumFillExposure(quotes, "no");
    assert.equal(partial.length, count - 1);
    partial.forEach((exposure, index) => {
      const bought = index + 1;
      assert.equal(exposure.outcomes.length, count);
      // If a bought outcome wins, the other bought NO pay; if an unbought one wins, all bought NO pay.
      assert.equal(exposure.outcomes[0]!.estimatedPayout?.amount, 1_300_000n * BigInt(bought - 1));
      assert.equal(exposure.outcomes[count - 1]!.estimatedPayout?.amount, 1_300_000n * BigInt(bought));
      assert.equal(exposure.remainingCost?.amount, 1_000_000n * BigInt(bought));
    });
  }
  assert.throws(() => calculateBasketExposure([{ market: "only", noTokens: null, remainingCost: null }]));
});

test("a recorded basket has one buy per outcome and completes after the last", () => {
  for (const count of counts) {
    const addresses = legIndexes(count).map(leg => `market-${leg}`);
    let basket = transitionManualBasket(createManualBasket("basket", "wallet", addresses), { type: "acknowledge" });
    assert.deepEqual(manualBasketLegs(basket), legIndexes(count));
    for (const leg of legIndexes(count)) {
      assert.notEqual(manualBasketStatus(basket), "complete");
      if (leg < count - 1) assert.throws(() => transitionManualBasket(basket, { type: "prepare", leg: leg + 1, wallet: "wallet", attemptId: "early", quoteId: "q" }));
      basket = transitionManualBasket(basket, { type: "prepare", leg, wallet: "wallet", attemptId: `a${leg}`, quoteId: `q${leg}` });
      basket = transitionManualBasket(basket, { type: "submitted", leg, attemptId: `a${leg}`, signature: `s${leg}` });
      basket = transitionManualBasket(basket, { type: "confirmed", leg, attemptId: `a${leg}`, signature: `s${leg}` });
      basket = transitionManualBasket(basket, { type: "reconciled", leg, attemptId: `a${leg}`, signature: `s${leg}`, acquiredMicro: "5" });
    }
    assert.equal(manualBasketStatus(basket), "complete");
    assert.throws(() => transitionManualBasket(basket, { type: "prepare", leg: count, wallet: "wallet", attemptId: "x", quoteId: "q" }));
    // Backing one outcome the indirect way buys every other outcome.
    const others = legIndexes(count).filter(leg => leg !== 1);
    assert.deepEqual(manualBasketLegs(createManualBasket("b", "w", addresses, others)), others);
    assert.throws(() => createManualBasket("b", "w", addresses, [count]));
  }
  assert.throws(() => createManualBasket("b", "w", ["only"]));
  assert.throws(() => createManualBasket("b", "w", legIndexes(9).map(String)));
});
