import { legIndexes, supportedOutcomeCount, validLegIndex } from "./outcomes.js";

/** Pure workflow model. It neither signs nor authorizes chain transactions. */
/** "skipped" marks a leg the position does not use: backing one outcome buys that outcome alone, or every other one. */
export type ManualLegStatus = "skipped" | "ready" | "awaiting_signature" | "submitted" | "unknown" | "confirmed" | "reconciled" | "failed";
export type ManualLeg = {
  address: string;
  status: ManualLegStatus;
  attemptId: string | null;
  quoteId: string | null;
  signature: string | null;
  acquiredMicro: string | null;
};
export type ManualBasket = {
  id: string;
  wallet: string;
  acknowledged: boolean;
  stopped: boolean;
  /** One entry per outcome, in the market's order. */
  legs: ManualLeg[];
};

type Index = number;
export type ManualEvent =
  | { type: "acknowledge" }
  | { type: "prepare"; leg: Index; wallet: string; attemptId: string; quoteId: string }
  | { type: "submitted"; leg: Index; attemptId: string; signature: string }
  | { type: "unknown"; leg: Index; attemptId: string; signature?: string }
  | { type: "confirmed"; leg: Index; attemptId: string; signature: string }
  | { type: "reconciled"; leg: Index; attemptId: string; signature: string; acquiredMicro: string }
  | { type: "failed"; leg: Index; attemptId: string; signature: string }
  | { type: "retry_ready"; leg: Index; attemptId: string; signature: string }
  | { type: "atomic_reconciled"; attemptId: string; quoteId: string; signature: string; acquiredMicro: string[] }
  | { type: "atomic_failed"; attemptId: string; quoteId: string; signature: string }
  | { type: "wallet_changed" };

export function createManualBasket(id: string, wallet: string, addresses: readonly string[], active: readonly number[] = legIndexes(addresses.length)): ManualBasket {
  if (!id || !wallet || !supportedOutcomeCount(addresses.length) || addresses.some((address) => !address) || new Set(addresses).size !== addresses.length) throw new Error("Invalid basket identity");
  if (active.length === 0 || new Set(active).size !== active.length || active.some(leg => !validLegIndex(leg, addresses.length))) throw new Error("Invalid basket legs");
  return {
    id, wallet, acknowledged: false, stopped: false,
    legs: addresses.map((address, index): ManualLeg => ({ address, status: active.includes(index) ? "ready" : "skipped", attemptId: null, quoteId: null, signature: null, acquiredMicro: null })),
  };
}

/** The legs this position buys, in order. */
export const manualBasketLegs = (basket: Pick<ManualBasket, "legs">) => basket.legs.flatMap((leg, index) => leg.status === "skipped" ? [] : [index]);
const done = (leg: ManualLeg) => leg.status === "reconciled" || leg.status === "skipped";

/** Callers must persist each transition and enforce quote, simulation and chain checks separately. */
export function transitionManualBasket(basket: ManualBasket, event: ManualEvent): ManualBasket {
  const next: ManualBasket = { ...basket, legs: basket.legs.map((leg) => ({ ...leg })) };
  if (event.type === "acknowledge") {
    if (next.stopped) throw new Error("Basket stopped");
    next.acknowledged = true;
    return next;
  }
  if (event.type === "wallet_changed") {
    next.stopped = true;
    for (const leg of next.legs) {
      if (leg.status === "awaiting_signature") leg.status = "unknown";
    }
    return next;
  }
  if (event.type === "atomic_reconciled") {
    if (next.stopped || !next.acknowledged || !event.attemptId || !event.quoteId || !event.signature ||
      event.acquiredMicro.length !== next.legs.length || next.legs.some((leg, index) => leg.status !== "ready" || !/^[1-9][0-9]*$/.test(event.acquiredMicro[index]!))) throw new Error("Invalid atomic reconciliation");
    for (const [index, leg] of next.legs.entries()) {
      leg.status = "reconciled"; leg.attemptId = event.attemptId; leg.quoteId = event.quoteId;
      leg.signature = event.signature; leg.acquiredMicro = event.acquiredMicro[index]!;
    }
    return next;
  }
  if (event.type === "atomic_failed") {
    if (next.stopped || !next.acknowledged || !event.attemptId || !event.quoteId || !event.signature || next.legs.some(leg => leg.status !== "ready")) throw new Error("Invalid atomic failure");
    for (const leg of next.legs) { leg.status = "failed"; leg.attemptId = event.attemptId; leg.quoteId = event.quoteId; leg.signature = event.signature; }
    next.stopped = true;
    return next;
  }
  const leg = next.legs[event.leg];
  if (!leg) throw new Error("Invalid leg");
  if (event.type === "prepare") {
    if (next.stopped || !next.acknowledged || event.wallet !== next.wallet || !event.attemptId || !event.quoteId) throw new Error("Manual approval requirements not met");
    if (leg.status !== "ready" || next.legs.some((item) => item.attemptId === event.attemptId)) throw new Error("Attempt already used");
    if (next.legs.some((item, index) => index < event.leg && !done(item)) || next.legs.some((item, index) => index !== event.leg && ["awaiting_signature", "submitted", "unknown", "confirmed"].includes(item.status))) throw new Error("Previous attempt requires reconciliation");
    leg.status = "awaiting_signature"; leg.attemptId = event.attemptId; leg.quoteId = event.quoteId;
    return next;
  }
  if (leg.attemptId !== event.attemptId || !event.attemptId) throw new Error("Attempt mismatch");
  if (event.type === "submitted") {
    if (next.stopped || leg.status !== "awaiting_signature" || !event.signature || next.legs.some((item) => item.signature === event.signature)) throw new Error("Invalid submission");
    leg.status = "submitted"; leg.signature = event.signature;
  } else if (event.type === "unknown") {
    if (!["awaiting_signature", "submitted", "unknown"].includes(leg.status)) throw new Error("Invalid unknown transition");
    if (event.signature && leg.signature && event.signature !== leg.signature) throw new Error("Signature mismatch");
    if (event.signature && next.legs.some((item, index) => index !== event.leg && item.signature === event.signature)) throw new Error("Duplicate signature");
    leg.signature = leg.signature ?? event.signature ?? null; leg.status = "unknown";
  } else if (event.type === "confirmed") {
    if (!["submitted", "unknown"].includes(leg.status) || !event.signature || (leg.signature !== null && leg.signature !== event.signature)) throw new Error("Invalid confirmation");
    if (next.legs.some((item, index) => index !== event.leg && item.signature === event.signature)) throw new Error("Duplicate signature");
    leg.signature = event.signature; leg.status = "confirmed";
  } else if (event.type === "reconciled") {
    if (leg.status !== "confirmed" || leg.signature !== event.signature || !/^[1-9][0-9]*$/.test(event.acquiredMicro)) throw new Error("Invalid reconciliation");
    leg.status = "reconciled"; leg.acquiredMicro = event.acquiredMicro;
  } else if (event.type === "retry_ready") {
    if (!["submitted", "unknown"].includes(leg.status) || leg.signature !== event.signature) throw new Error("Invalid release");
    next.legs[event.leg] = { address: leg.address, status: "ready", attemptId: null, quoteId: null, signature: null, acquiredMicro: null };
  } else if (event.type === "failed") {
    if (!["submitted", "unknown"].includes(leg.status) || !event.signature || leg.signature !== event.signature) throw new Error("Invalid failure");
    leg.status = "failed"; next.stopped = true;
  }
  return next;
}

export function manualBasketStatus(basket: ManualBasket): "complete" | "partial" | "pending" | "stopped" | "empty" {
  if (basket.legs.every(done)) return "complete";
  if (basket.legs.some((leg) => ["submitted", "unknown", "confirmed"].includes(leg.status))) return "pending";
  if (basket.legs.some((leg) => leg.status === "reconciled")) return "partial";
  return basket.stopped ? "stopped" : "empty";
}
