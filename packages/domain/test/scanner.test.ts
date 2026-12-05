import assert from "node:assert/strict";
import test from "node:test";
import { groupQuoteFromEvaluation, rankFreshQuotes, type GroupQuote } from "../src/scanner.js";
import { evaluateFixedQuotes, type LegQuote } from "../src/surplus.js";

function quote(protectedSurplusMicro: string, optimisticSurplusMicro: string, quotedAtUnix: number): GroupQuote {
  return {
    budgetMicro: "10000000",
    quotedAtUnix,
    eligible: true,
    reason: null,
    protectedSurplusMicro,
    optimisticSurplusMicro,
    yesPrices: [0.4, 0.4, 0.4],
    yesPriceSum: 1.2,
    drift: 0.2,
    solFeeLamports: "0",
    solFeeNote: "not measured",
    simulated: false,
  };
}

test("fresh quotes rank by protected surplus and leave a higher optimistic figure unsorted", () => {
  const now = 1_000;
  const ranked = rankFreshQuotes(
    [
      { id: "optimistic", integrityOk: true, quote: quote("1000", "9000", now) },
      { id: "protected", integrityOk: true, quote: quote("4000", "1000", now) },
      { id: "stale", integrityOk: true, quote: quote("8000", "8000", now - 16) },
      { id: "blocked", integrityOk: false, quote: quote("7000", "7000", now) },
    ],
    now,
  );
  assert.deepEqual(
    ranked.map((row) => row.id),
    ["protected", "optimistic"],
  );
});

test("a positive optimistic surplus does not make the stored quote eligible", () => {
  const leg = (minimumOutput: bigint, expectedOutput: bigint): LegQuote => ({
    input: 3_000_000n,
    expectedOutput,
    minimumOutput,
    fee: 60_000n,
  });
  const evaluation = evaluateFixedQuotes(
    [leg(4_200_000n, 4_800_000n), leg(4_200_000n, 4_800_000n), leg(4_200_000n, 4_800_000n)],
    5_000n,
  );
  const stored = groupQuoteFromEvaluation(evaluation, 9_000_000n, 50, [0.3, 0.3, 0.3]);
  assert.equal(stored.eligible, false);
  assert.equal(stored.simulated, false);
  assert.equal(stored.solFeeNote, "not measured");
  assert.ok(stored.optimisticSurplusMicro !== null);
  assert.ok(BigInt(stored.optimisticSurplusMicro!) > 0n);
});

test("future, zero and malformed protected values cannot enter ranking", () => {
  const rows = ["0", "-1", "bad", "1"].map((value, index) => ({ id: index, integrityOk: true, quote: quote(value, "999", index === 3 ? 1001 : 1000) }));
  assert.deepEqual(rankFreshQuotes(rows, 1000), []);
});
