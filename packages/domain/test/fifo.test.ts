import assert from "node:assert/strict";
import test from "node:test";
import { allocateFifo, allocateFullMarketClaim, type AccountingLot } from "../src/fifo.js";
import { musdc } from "../src/surplus.js";
import type { TokenAmount } from "../src/types.js";

const tokens = (amount: bigint, symbol = "NO"): TokenAmount => ({ amount, decimals: 6, symbol });
const lot = (id: string, basketId: string | null, sequence: bigint, quantity: bigint, cost: bigint | null, mint = "no", symbol = "NO"): AccountingLot => ({
  id, basketId, sequence, mint, quantity: tokens(quantity, symbol), remainingCost: cost === null ? null : musdc(cost),
});

test("partial exits consume oldest lots and conserve cost and proceeds despite rounding", () => {
  const a = lot("a", "basket-a", 1n, 3n, 7n);
  const b = lot("b", "basket-b", 2n, 4n, 5n);
  const result = allocateFifo([b, a], "no", tokens(5n), musdc(11n));
  assert.deepEqual(result.allocations.map((x) => [x.lotId, x.quantity.amount, x.allocatedCost?.amount, x.proceeds.amount]), [["a", 3n, 7n, 6n], ["b", 2n, 2n, 5n]]);
  assert.equal(result.remainingLots[0]?.quantity.amount, 2n);
  assert.equal(result.remainingLots[0]?.remainingCost?.amount, 3n);
  const remainder = allocateFifo(result.remainingLots, "no", tokens(2n), musdc(0n));
  assert.equal(remainder.allocations[0]?.allocatedCost?.amount, 3n);
  assert.equal(a.quantity.amount, 3n);
});

test("unknown acquisition costs remain unknown for both realized and remaining positions", () => {
  const result = allocateFifo([lot("external", null, 0n, 5n, null)], "no", tokens(2n), musdc(3n));
  assert.equal(result.allocations[0]?.allocatedCost, null);
  assert.equal(result.allocations[0]?.collateralResult, null);
  assert.equal(result.remainingLots[0]?.remainingCost, null);
});

test("one full claim allocates YES and NO balances across shared basket lots", () => {
  const result = allocateFullMarketClaim({
    yesMint: "yes", noMint: "no", yesBalance: tokens(2n, "YES"), noBalance: tokens(5n),
    yesLots: [lot("yes1", "basket-a", 1n, 2n, 1n, "yes", "YES")],
    noLots: [lot("no2", null, 3n, 2n, null), lot("no1", "basket-b", 2n, 3n, 2n)],
    winningSide: "no", collateralReceived: musdc(5n),
  });
  assert.equal(result.yes.allocations[0]?.proceeds.amount, 0n);
  assert.equal(result.yes.allocations[0]?.collateralResult?.amount, -1n);
  assert.deepEqual(result.no.allocations.map((x) => [x.basketId, x.proceeds.amount, x.collateralResult?.amount ?? null]), [["basket-b", 3n, 1n], [null, 2n, null]]);
  assert.equal(result.no.remainingLots.length, 0);
});

test("claims reject missing holdings and lots from a different mint", () => {
  const input = { yesMint: "yes", noMint: "no", yesBalance: tokens(0n, "YES"), noBalance: tokens(5n), yesLots: [], noLots: [lot("n", "b", 1n, 4n, 2n)], winningSide: "no" as const, collateralReceived: musdc(5n) };
  assert.throws(() => allocateFullMarketClaim(input));
  assert.throws(() => allocateFullMarketClaim({ ...input, noLots: [lot("n", "b", 1n, 5n, 2n, "wrong")] }));
  assert.throws(() => allocateFullMarketClaim({ ...input, noLots: [lot("n", "b", 1n, 5n, 2n)], winningSide: "yes" }));
});

test("rejects oversized dispositions, duplicated ordering and invalid costs", () => {
  const a = lot("a", "b", 1n, 5n, 2n);
  assert.throws(() => allocateFifo([a], "no", tokens(6n), musdc(3n)));
  assert.throws(() => allocateFifo([a, lot("b", "b", 1n, 1n, 0n)], "no", tokens(1n), musdc(1n)));
  assert.throws(() => allocateFifo([{ ...a, remainingCost: musdc(-1n) }], "no", tokens(1n), musdc(1n)));
});
