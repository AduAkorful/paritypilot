import test from "node:test";
import assert from "node:assert/strict";
import { createManualBasket, manualBasketLegs, manualBasketStatus, transitionManualBasket as step } from "../src/manual-execution.js";

const basket = () => createManualBasket("basket", "wallet", ["a", "b", "c"]);
const prepare = (leg: 0 | 1 | 2) => ({ type: "prepare", leg, wallet: "wallet", attemptId: `attempt${leg}`, quoteId: `quote${leg}` } as const);
const submit = (leg: 0 | 1 | 2) => ({ type: "submitted", leg, attemptId: `attempt${leg}`, signature: `sig${leg}` } as const);
const confirm = (leg: 0 | 1 | 2) => ({ type: "confirmed", leg, attemptId: `attempt${leg}`, signature: `sig${leg}` } as const);
const reconcile = (leg: 0 | 1 | 2) => ({ type: "reconciled", leg, attemptId: `attempt${leg}`, signature: `sig${leg}`, acquiredMicro: "123" } as const);

test("manual legs need acknowledgement, separate preparation, confirmation and reconciliation", () => {
  let state = basket();
  assert.throws(() => step(state, prepare(0)));
  state = step(state, { type: "acknowledge" });
  for (const leg of [0, 1, 2] as const) {
    state = step(state, prepare(leg));
    assert.throws(() => step(state, submit(leg === 0 ? 1 : 0)));
    state = step(state, submit(leg));
    assert.throws(() => step(state, reconcile(leg)));
    state = step(state, confirm(leg));
    assert.equal(manualBasketStatus(state), "pending");
    state = step(state, reconcile(leg));
    assert.equal(manualBasketStatus(state), leg === 2 ? "complete" : "partial");
  }
});

test("unknown status survives reload and blocks duplicate or later submissions", () => {
  let state = step(basket(), { type: "acknowledge" });
  state = step(step(state, prepare(0)), submit(0));
  state = step(state, { type: "unknown", leg: 0, attemptId: "attempt0" });
  state = JSON.parse(JSON.stringify(state));
  assert.throws(() => step(state, prepare(1)));
  assert.throws(() => step(state, submit(0)));
  assert.throws(() => step(state, { ...confirm(0), signature: "other" }));
  state = step(state, confirm(0));
  state = step(state, reconcile(0));
  assert.equal(manualBasketStatus(state), "partial");
  assert.equal(step(state, prepare(1)).legs[1].status, "awaiting_signature");
});

test("failed later leg stops progression and preserves confirmed exposure", () => {
  let state = step(basket(), { type: "acknowledge" });
  state = step(step(step(step(state, prepare(0)), submit(0)), confirm(0)), reconcile(0));
  state = step(step(state, prepare(1)), submit(1));
  state = step(state, { type: "failed", leg: 1, attemptId: "attempt1", signature: "sig1" });
  assert.equal(manualBasketStatus(state), "partial");
  assert.equal(state.legs[0].acquiredMicro, "123");
  assert.throws(() => step(state, prepare(2)));
});

test("wallet change preserves an ambiguous in-flight attempt for reconciliation", () => {
  let state = step(basket(), { type: "acknowledge" });
  state = step(state, prepare(0));
  state = step(state, { type: "wallet_changed" });
  assert.equal(state.legs[0].status, "unknown");
  assert.throws(() => step(state, prepare(1)));
  state = step(state, { type: "confirmed", leg: 0, attemptId: "attempt0", signature: "sig0" });
  state = step(state, reconcile(0));
  assert.equal(manualBasketStatus(state), "partial");
  assert.throws(() => step(state, prepare(1)));
});

test("rejects duplicate legs, wallet mismatches, and invalid reconciliation", () => {
  assert.throws(() => createManualBasket("id", "wallet", ["a", "a", "c"]));
  let state = step(basket(), { type: "acknowledge" });
  assert.throws(() => step(state, { ...prepare(0), wallet: "other" }));
  state = step(step(step(state, prepare(0)), submit(0)), confirm(0));
  assert.throws(() => step(state, { ...reconcile(0), acquiredMicro: "0" }));
});

test("atomic basket reconciliation records one signature across all three legs", () => {
  const ready = step(basket(), { type: "acknowledge" });
  const complete = step(ready, { type: "atomic_reconciled", attemptId: "atomic", quoteId: "quote", signature: "one-signature", acquiredMicro: ["11", "22", "33"] });
  assert.equal(manualBasketStatus(complete), "complete");
  assert.deepEqual(complete.legs.map(leg => leg.signature), ["one-signature", "one-signature", "one-signature"]);
  assert.deepEqual(complete.legs.map(leg => leg.acquiredMicro), ["11", "22", "33"]);
  assert.throws(() => step(complete, { type: "atomic_reconciled", attemptId: "again", quoteId: "quote", signature: "other", acquiredMicro: ["1", "1", "1"] }));
});

test("a finalized atomic failure stops the basket without inventing acquired amounts", () => {
  const stopped = step(step(basket(), { type: "acknowledge" }), { type: "atomic_failed", attemptId: "atomic", quoteId: "quote", signature: "one-signature" });
  assert.equal(manualBasketStatus(stopped), "stopped");
  assert.ok(stopped.legs.every(leg => leg.status === "failed" && leg.acquiredMicro === null && leg.signature === "one-signature"));
  assert.throws(() => step(stopped, { type: "atomic_reconciled", attemptId: "atomic", quoteId: "quote", signature: "one-signature", acquiredMicro: ["1", "1", "1"] }));
});

test("a position on one outcome skips the legs it does not buy and completes on the rest", () => {
  // Backing the middle outcome by buying NO on the two others.
  let state = step(createManualBasket("basket", "wallet", ["a", "b", "c"], [0, 2]), { type: "acknowledge" });
  assert.deepEqual(state.legs.map(leg => leg.status), ["ready", "skipped", "ready"]);
  assert.deepEqual(manualBasketLegs(state), [0, 2]);
  assert.throws(() => step(state, prepare(1)));
  assert.throws(() => step(state, prepare(2)));
  for (const leg of [0, 2] as const) {
    state = step(step(step(step(state, prepare(leg)), submit(leg)), confirm(leg)), reconcile(leg));
    assert.equal(manualBasketStatus(state), leg === 2 ? "complete" : "partial");
  }
  assert.equal(state.legs[1].status, "skipped");

  // Buying YES on one outcome is a single buy.
  let single = step(createManualBasket("single", "wallet", ["a", "b", "c"], [1]), { type: "acknowledge" });
  assert.equal(manualBasketStatus(single), "empty");
  single = step(step(step(step(single, prepare(1)), submit(1)), confirm(1)), reconcile(1));
  assert.equal(manualBasketStatus(single), "complete");
});
