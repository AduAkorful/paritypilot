import assert from "node:assert/strict";
import test from "node:test";
import { calculateBasketExposure, calculateStrategyPayouts, minimumFillExposure, type ExposureLeg } from "../src/exposure.js";
import { musdc } from "../src/surplus.js";

const leg = (market: string, quantity: bigint | null, cost: bigint | null): ExposureLeg => ({
  market,
  noTokens: quantity === null ? null : { amount: quantity, decimals: 6, symbol: "NO" },
  remainingCost: cost === null ? null : musdc(cost),
});

test("partial NO baskets show different hypothetical payouts for each winning outcome", () => {
  const exposure = calculateBasketExposure([leg("a", 5_000_000n, 3_000_000n), leg("b", 2_000_000n, 1_500_000n), leg("c", 0n, 0n)]);
  assert.deepEqual(exposure.outcomes.map((o) => o.estimatedPayout?.amount), [2_000_000n, 5_000_000n, 7_000_000n]);
  assert.deepEqual(exposure.outcomes.map((o) => o.estimatedCollateralResult?.amount), [-2_500_000n, 500_000n, 2_500_000n]);
  assert.equal(exposure.worstEstimatedPayout?.amount, 2_000_000n);
  assert.equal(exposure.remainingCost?.amount, 4_500_000n);
});

test("unknown holdings and cost stay unknown without hiding independently computable payouts", () => {
  const exposure = calculateBasketExposure([leg("a", null, null), leg("b", 2n, 1n), leg("c", 3n, 1n)]);
  assert.deepEqual(exposure.outcomes.map((o) => o.estimatedPayout?.amount ?? null), [5n, null, null]);
  assert.deepEqual(exposure.outcomes.map((o) => o.estimatedCollateralResult), [null, null, null]);
  assert.equal(exposure.worstEstimatedPayout, null);
  assert.equal(exposure.remainingCost, null);
});

test("complete symmetric holdings and large values retain exact micro-unit arithmetic", () => {
  const q = 10n ** 22n;
  const exposure = calculateBasketExposure([leg("a", q, 0n), leg("b", q, 0n), leg("c", q, 0n)]);
  assert.deepEqual(exposure.outcomes.map((o) => o.estimatedPayout?.amount), [2n * q, 2n * q, 2n * q]);
  assert.equal(exposure.worstEstimatedPayout?.amount, 2n * q);
});

test("invalid identities, negative amounts, decimals and collateral are rejected", () => {
  assert.throws(() => calculateBasketExposure([leg("a", 0n, 0n), leg("a", 0n, 0n), leg("c", 0n, 0n)]));
  assert.throws(() => calculateBasketExposure([leg("a", -1n, 0n), leg("b", 0n, 0n), leg("c", 0n, 0n)]));
  assert.throws(() => calculateBasketExposure([{ ...leg("a", 1n, 0n), noTokens: { amount: 1n, decimals: 9, symbol: "NO" } }, leg("b", 0n, 0n), leg("c", 0n, 0n)]));
  assert.throws(() => calculateBasketExposure([{ ...leg("a", 1n, 0n), remainingCost: { amount: 1n, decimals: 6, symbol: "SOL" } }, leg("b", 0n, 0n), leg("c", 0n, 0n)]));
});

test("a single NO leg can pay zero if its own YES outcome wins", () => {
  const exposure = calculateBasketExposure([leg("a", 5_000_000n, 3_000_000n), leg("b", 0n, 0n), leg("c", 0n, 0n)]);
  assert.deepEqual(exposure.outcomes.map((o) => o.estimatedPayout?.amount), [0n, 5_000_000n, 5_000_000n]);
  assert.equal(exposure.worstEstimatedPayout?.amount, 0n);
});

test("review uses ordered minimum fills and the spend of only the filled legs", () => {
  const [one, two] = minimumFillExposure([
    { market: "a", minimumOutputMicro: "8", inputMicro: "4" },
    { market: "b", minimumOutputMicro: "7", inputMicro: "3" },
    { market: "c", minimumOutputMicro: "6", inputMicro: "2" },
  ]);
  assert.deepEqual(one!.outcomes.map(outcome => outcome.estimatedPayout?.amount), [0n, 8n, 8n]);
  assert.deepEqual(two!.outcomes.map(outcome => outcome.estimatedPayout?.amount), [7n, 8n, 15n]);
  assert.equal(two!.remainingCost?.amount, 7n);
});

test("YES risk pays only the winning YES leg and unbought outcomes have zero minimum payout", () => {
  const [one, two] = minimumFillExposure([
    { market: "a", minimumOutputMicro: "8", inputMicro: "4" },
    { market: "b", minimumOutputMicro: "7", inputMicro: "3" },
    { market: "c", minimumOutputMicro: "6", inputMicro: "2" },
  ], "yes");
  assert.deepEqual(one!.outcomes.map(outcome => outcome.estimatedPayout?.amount), [8n, 0n, 0n]);
  assert.equal(one!.worstEstimatedPayout?.amount, 0n);
  assert.deepEqual(two!.outcomes.map(outcome => outcome.estimatedPayout?.amount), [8n, 7n, 0n]);
  assert.equal(two!.worstEstimatedPayout?.amount, 0n);
});

test("strategy payout helper uses winning YES quantity and rejects unknown minimum", () => {
  const payout = calculateStrategyPayouts([
    { market: "a", yesTokens: 8n, noTokens: 1n },
    { market: "b", yesTokens: 7n, noTokens: 2n },
    { market: "c", yesTokens: 6n, noTokens: 3n },
  ], "yes");
  assert.deepEqual(payout.outcomes.map(row => row.estimatedPayoutMicro), [8n, 7n, 6n]);
  assert.equal(payout.lowestPayoutMicro, 6n);
  const unknown = calculateStrategyPayouts([
    { market: "a", yesTokens: 8n, noTokens: 1n },
    { market: "b", yesTokens: null, noTokens: 2n },
    { market: "c", yesTokens: 6n, noTokens: 3n },
  ], "yes");
  assert.equal(unknown.lowestPayoutMicro, null);
});
