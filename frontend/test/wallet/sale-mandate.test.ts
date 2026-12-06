import assert from "node:assert/strict";
import test from "node:test";
import { nextSaleStep, saleFloor, type SaleMandate, type SaleView } from "../../src/wallet/sale-mandate";

const mandate = (change: Partial<SaleMandate> = {}): SaleMandate => ({ basketId: "b", wallet: "w", floorMicro: saleFloor("9000000"), expiresAtMs: 10_000, securedMicro: "0", preparations: 0, statusChecks: 0, ...change });
const view = (change: Partial<SaleView> = {}): SaleView => ({
  nowMs: 1_000, busy: false, error: false, interrupted: false, remaining: [0, 1, 2], availabilityLoading: false, prepared: null,
  quotedMinimums: { 0: "3000000", 1: "3000000", 2: "3000000" }, ...change,
});

test("the approved floor leaves one percent of room under the quoted minimum", () => {
  assert.equal(saleFloor("9000000"), "8910000");
});

test("a sale run prepares, approves and finishes one outcome at a time", () => {
  assert.deepEqual(nextSaleStep(mandate(), view()), { do: "prepare", leg: 0 });
  assert.deepEqual(nextSaleStep(mandate(), view({ prepared: { leg: 0, minimumMicro: "3000000", expired: false } })), { do: "approve" });
  // An expired quote is replaced, not approved.
  assert.deepEqual(nextSaleStep(mandate(), view({ prepared: { leg: 0, minimumMicro: "3000000", expired: true } })), { do: "prepare", leg: 0 });
  assert.deepEqual(nextSaleStep(mandate({ securedMicro: "6000000" }), view({ remaining: [2] })), { do: "prepare", leg: 2 });
  assert.deepEqual(nextSaleStep(mandate({ securedMicro: "9000000" }), view({ remaining: [] })), { do: "done" });
});

test("a sale that would take the total under the approved floor is never approved", () => {
  // 2.90 + 3.00 + 3.00 = 8.90, under the 8.91 floor.
  assert.deepEqual(nextSaleStep(mandate(), view({ prepared: { leg: 0, minimumMicro: "2900000", expired: false } })), { do: "stop", reason: "below_floor" });
  // What is already sold counts, and so does a fall in an outcome not sold yet.
  assert.deepEqual(nextSaleStep(mandate({ securedMicro: "3000000" }), view({ remaining: [1, 2], prepared: { leg: 1, minimumMicro: "3000000", expired: false }, quotedMinimums: { 1: "3000000", 2: "2800000" } })), { do: "stop", reason: "below_floor" });
  assert.deepEqual(nextSaleStep(mandate({ securedMicro: "3000000" }), view({ remaining: [1, 2], prepared: { leg: 1, minimumMicro: "3000000", expired: false }, quotedMinimums: { 1: "3000000", 2: "2950000" } })), { do: "approve" });
});

test("a sale run waits or stops when it cannot safely continue", () => {
  assert.deepEqual(nextSaleStep(mandate(), view({ busy: true })), { do: "wait" });
  assert.deepEqual(nextSaleStep(mandate(), view({ error: true })), { do: "stop", reason: "error" });
  // A sale that was sent is checked until it confirms, a limited number of times.
  assert.deepEqual(nextSaleStep(mandate(), view({ interrupted: true })), { do: "check_status" });
  assert.deepEqual(nextSaleStep(mandate({ statusChecks: 12 }), view({ interrupted: true })), { do: "stop", reason: "pending" });
  assert.deepEqual(nextSaleStep(mandate(), view({ nowMs: 10_000 })), { do: "stop", reason: "expired" });
  assert.deepEqual(nextSaleStep(mandate({ preparations: 24 }), view()), { do: "stop", reason: "no_terms" });
  assert.deepEqual(nextSaleStep(mandate(), view({ prepared: { leg: 0, minimumMicro: "3000000", expired: false }, quotedMinimums: null })), { do: "wait" });
  assert.deepEqual(nextSaleStep(mandate(), view({ prepared: { leg: 0, minimumMicro: "3000000", expired: false }, quotedMinimums: { 0: "3000000", 1: "3000000" } })), { do: "stop", reason: "unavailable" });
});
