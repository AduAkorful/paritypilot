import assert from "node:assert/strict";
import test from "node:test";
import { compareOutcomeRoutes, outcomeRouteLegs, sizeOutcomeRoute, type OutcomeQuoter } from "../src/index.js";

// Fixed prices with no price impact, so every figure can be checked by hand. Minimum fill equals expected fill.
const flat = (yes: number[]): OutcomeQuoter => (side, leg, input) => {
  const priceMicro = BigInt(Math.round((side === "yes" ? yes[leg]! : 1 - yes[leg]!) * 1_000_000));
  const output = input * 1_000_000n / priceMicro;
  return { ok: true, quote: { input, expectedOutput: output, minimumOutput: output, fee: 0n } };
};
const near = (actual: bigint, expected: number, tolerance = 5) => assert.ok(Math.abs(Number(actual) - expected) <= tolerance, `${actual} is not within ${tolerance} of ${expected}`);

test("the routes buy YES on the outcome, or NO on every other outcome", () => {
  assert.deepEqual(outcomeRouteLegs("direct", 1, 3), [1]);
  assert.deepEqual(outcomeRouteLegs("indirect", 1, 3), [0, 2]);
  assert.deepEqual(outcomeRouteLegs("indirect", 0, 5), [1, 2, 3, 4]);
  assert.throws(() => outcomeRouteLegs("direct", 3, 3));
});

test("when the YES prices add up to more than 100%, the indirect route is cheaper by the hand-calculated amount", () => {
  // YES 40 + 35 + 35 = 110%. Backing A with 10.00 at risk.
  // Direct: 10 / 0.40 = 25 YES. Wins 25, otherwise 0.
  // Indirect: q NO on B and C costs 0.65q each = 1.30q; q comes back whatever happens, so 0.30q is at risk: q = 33.333333.
  // It costs 43.333333, pays 66.666666 if A wins and 33.333333 otherwise.
  const result = compareOutcomeRoutes(flat([0.40, 0.35, 0.35]), 3, 0, 10_000_000n, 100_000_000n);
  assert.ok(result.direct.ok && result.indirect.ok);
  const direct = result.direct.quote, indirect = result.indirect.quote;
  assert.equal(direct.spendMicro, 10_000_000n);
  assert.equal(direct.winPayoutMicro, 25_000_000n);
  assert.equal(direct.otherwisePayoutMicro, 0n);
  assert.equal(direct.allNoPayoutMicro, 0n);
  assert.equal(direct.effectivePricePpm, 400_000n);
  near(indirect.spendMicro, 43_333_333);
  near(indirect.winPayoutMicro, 66_666_666);
  near(indirect.otherwisePayoutMicro, 33_333_333);
  near(indirect.allNoPayoutMicro, 66_666_666);
  near(indirect.atRiskMicro, 10_000_000);
  assert.ok(indirect.atRiskMicro <= 10_000_000n);
  near(indirect.effectivePricePpm!, 300_000);
  assert.deepEqual(indirect.legs.map(leg => leg.leg), [1, 2]);
  assert.equal(result.cheaper, "indirect");
  near(result.advantageMicro!, 8_333_333, 10);
});

test("when the YES prices add up to less than 100%, buying YES directly is cheaper", () => {
  const result = compareOutcomeRoutes(flat([0.30, 0.30, 0.30]), 3, 2, 5_000_000n, 100_000_000n);
  assert.equal(result.cheaper, "direct");
  assert.ok(result.indirect.ok && result.indirect.quote.effectivePricePpm! > 300_000n);
});

test("the indirect route never spends past the capital ceiling", () => {
  const result = sizeOutcomeRoute(flat([0.40, 0.35, 0.35]), 3, 0, "indirect", { atRiskMicro: 10_000_000n, capitalCeilingMicro: 25_000_000n });
  assert.ok(result.ok);
  assert.ok(result.quote.spendMicro <= 25_000_000n);
  assert.ok(result.quote.atRiskMicro < 10_000_000n);
});

test("after the first leg is bought, the second is sized to match what the first actually holds", () => {
  const quoter = flat([0.40, 0.35, 0.35]);
  // Leg B was bought for 21.00 and holds 32 NO; prices then moved against leg C (YES C fell to 30%, so NO C costs 0.70).
  const moved = flat([0.40, 0.35, 0.30]);
  const result = sizeOutcomeRoute(moved, 3, 0, "indirect", { capitalMicro: 45_000_000n }, [{ leg: 1, spent: 21_000_000n, acquired: 32_000_000n }]);
  assert.ok(result.ok);
  const [held, bought] = result.quote.legs;
  assert.deepEqual([held!.leg, held!.held, bought!.leg, bought!.held], [1, true, 2, false]);
  near(bought!.minimumOutput, 32_000_000);
  near(bought!.input, 22_400_000);
  near(result.quote.winPayoutMicro, 64_000_000);
  near(result.quote.otherwisePayoutMicro, 32_000_000);
  // With too little left to match, it buys what the remaining capital allows and the table shows the uneven result.
  const short = sizeOutcomeRoute(moved, 3, 0, "indirect", { capitalMicro: 35_000_000n }, [{ leg: 1, spent: 21_000_000n, acquired: 32_000_000n }]);
  assert.ok(short.ok);
  near(short.quote.legs[1]!.minimumOutput, 20_000_000);
  near(short.quote.otherwisePayoutMicro, 20_000_000);
  void quoter;
});

test("a market that cannot be quoted or an amount too small to split is reported, not guessed", () => {
  const broken: OutcomeQuoter = () => ({ ok: false, reason: "unquotable" });
  assert.deepEqual(sizeOutcomeRoute(broken, 3, 0, "indirect", { capitalMicro: 10_000_000n }), { ok: false, route: "indirect", reason: "unquotable" });
  assert.deepEqual(sizeOutcomeRoute(flat([0.4, 0.3, 0.3]), 3, 0, "indirect", { capitalMicro: 1n }), { ok: false, route: "indirect", reason: "too_small" });
});

test("when the capital ceiling holds the indirect route back, both routes are compared at the amount it reached", () => {
  // At these prices 10.00 at risk needs 43.33 of capital; a 25.00 ceiling allows q = 19.230769, which risks 5.769231.
  const result = compareOutcomeRoutes(flat([0.40, 0.35, 0.35]), 3, 0, 10_000_000n, 25_000_000n);
  assert.ok(result.direct.ok && result.indirect.ok);
  near(result.comparedAtRiskMicro, 5_769_231, 10);
  assert.equal(result.direct.quote.spendMicro, result.comparedAtRiskMicro);
  near(result.indirect.quote.spendMicro, 25_000_000, 10);
  assert.equal(result.cheaper, "indirect");
  // Direct wins 5.769231 / 0.40 - 5.769231 = 8.653846; indirect wins 19.230769 - 5.769231 = 13.461538.
  near(result.advantageMicro!, 4_807_692, 20);
});
