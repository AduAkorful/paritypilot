import assert from "node:assert/strict";
import test from "node:test";
import { mandateStore, nextMandateStep, type Mandate, type MandateView } from "../../src/wallet/basket-mandate";

const mandate = (overrides: Partial<Mandate> = {}): Mandate => ({
  basketId: "basket", wallet: "wallet", budgetMicro: "10000000", expiresAtMs: 100_000, statusChecks: 0, preparations: 0, ...overrides,
});
const view = (overrides: Partial<MandateView> = {}): MandateView => ({
  nowMs: 1_000, finished: false, busy: false, error: false, lossOffered: false, legNeedsDecision: false,
  needsStatusCheck: false, canPrepare: true, availabilityLoading: false, prepared: null, spentMicro: "0", ...overrides,
});

test("a one-approval run prepares, approves and checks each buy in turn", () => {
  assert.deepEqual(nextMandateStep(mandate(), view()), { do: "prepare" });
  assert.deepEqual(nextMandateStep(mandate(), view({ prepared: { inputMicro: "4000000", expired: false } })), { do: "approve" });
  assert.deepEqual(nextMandateStep(mandate(), view({ needsStatusCheck: true })), { do: "check_status" });
  assert.deepEqual(nextMandateStep(mandate(), view({ prepared: { inputMicro: "4000000", expired: true } })), { do: "prepare" });
  assert.deepEqual(nextMandateStep(mandate(), view({ busy: true, error: true })), { do: "wait" });
  assert.deepEqual(nextMandateStep(mandate(), view({ canPrepare: false, availabilityLoading: true })), { do: "wait" });
  assert.deepEqual(nextMandateStep(mandate(), view({ finished: true, error: true })), { do: "done" });
});

test("a one-approval run never spends past the approved amount", () => {
  const prepared = { inputMicro: "4000000", expired: false };
  assert.deepEqual(nextMandateStep(mandate(), view({ prepared, spentMicro: "6000000" })), { do: "approve" });
  assert.deepEqual(nextMandateStep(mandate(), view({ prepared, spentMicro: "6000001" })), { do: "stop", reason: "over_budget" });
});

test("anything unexpected stops the run and hands the decision back", () => {
  const stop = (reason: string) => ({ do: "stop", reason });
  assert.deepEqual(nextMandateStep(mandate(), view({ nowMs: 100_000 })), stop("expired"));
  assert.deepEqual(nextMandateStep(mandate(), view({ error: true })), stop("error"));
  assert.deepEqual(nextMandateStep(mandate(), view({ lossOffered: true })), stop("loss"));
  assert.deepEqual(nextMandateStep(mandate(), view({ legNeedsDecision: true })), stop("failed"));
  assert.deepEqual(nextMandateStep(mandate(), view({ canPrepare: false })), stop("unavailable"));
  assert.deepEqual(nextMandateStep(mandate({ statusChecks: 12 }), view({ needsStatusCheck: true })), stop("no_confirmation"));
  assert.deepEqual(nextMandateStep(mandate({ preparations: 24 }), view()), stop("no_terms"));
  // A sent buy is checked before a failed leg is judged, so a late confirmation is not misread.
  assert.deepEqual(nextMandateStep(mandate(), view({ needsStatusCheck: true, legNeedsDecision: true })), { do: "check_status" });
});

test("the approval is held for one basket and remembers why it stopped", () => {
  mandateStore.grant("basket-1", "wallet", "5000000", 1_000);
  assert.equal(mandateStore.snapshot().mandate?.basketId, "basket-1");
  assert.equal(mandateStore.snapshot().mandate?.expiresAtMs, 1_000 + 8 * 60_000);
  mandateStore.stop("loss");
  assert.deepEqual(mandateStore.snapshot(), { mandate: null, stopped: { basketId: "basket-1", reason: "loss" } });
  mandateStore.grant("basket-2", "wallet", "5000000");
  assert.equal(mandateStore.snapshot().stopped, null);
  mandateStore.finish();
  assert.deepEqual(mandateStore.snapshot(), { mandate: null, stopped: null });
});
