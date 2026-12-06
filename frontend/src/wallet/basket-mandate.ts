/**
 * One approval for every buy of a basket. A basket cannot fit in one Solana transaction (three swaps alone need
 * more than the 1,400,000 compute-unit limit), so the holder approves once and the page then sends
 * the buys one after another. Each buy is still prepared with a fresh price, carries its own
 * minimum, and goes through the same server checks as a buy approved by hand. Anything unexpected
 * stops the run and hands the decision back.
 */
export const MANDATE_LIFETIME_MS = 8 * 60_000;
const MAX_STATUS_CHECKS = 12;
// Up to eight outcomes, each with room for a few fresh prices.
const MAX_PREPARATIONS = 24;

export type Mandate = {
  basketId: string; wallet: string; budgetMicro: string; expiresAtMs: number;
  statusChecks: number; preparations: number;
};

export type MandateStop = "expired" | "error" | "loss" | "failed" | "unavailable" | "over_budget" | "no_confirmation" | "no_terms";

export type MandateView = {
  nowMs: number; finished: boolean; busy: boolean; error: boolean; lossOffered: boolean;
  /** The next leg's last attempt failed or has an unknown result. */
  legNeedsDecision: boolean;
  needsStatusCheck: boolean; canPrepare: boolean; availabilityLoading: boolean;
  prepared: { inputMicro: string; expired: boolean } | null;
  /** What the legs bought so far cost, in micro-units. */
  spentMicro: string;
};

export type MandateStep = { do: "done" | "wait" | "check_status" | "prepare" | "approve" } | { do: "stop"; reason: MandateStop };

/** Decides the single next action. It never approves terms that would take spending past the approved amount. */
export function nextMandateStep(mandate: Mandate, view: MandateView): MandateStep {
  if (view.finished) return { do: "done" };
  if (view.busy) return { do: "wait" };
  if (view.nowMs >= mandate.expiresAtMs) return { do: "stop", reason: "expired" };
  if (view.error) return { do: "stop", reason: "error" };
  if (view.lossOffered) return { do: "stop", reason: "loss" };
  if (view.needsStatusCheck) {
    return mandate.statusChecks >= MAX_STATUS_CHECKS ? { do: "stop", reason: "no_confirmation" } : { do: "check_status" };
  }
  if (view.legNeedsDecision) return { do: "stop", reason: "failed" };
  if (!view.canPrepare) return view.availabilityLoading ? { do: "wait" } : { do: "stop", reason: "unavailable" };
  if (view.prepared && !view.prepared.expired) {
    return BigInt(view.spentMicro) + BigInt(view.prepared.inputMicro) > BigInt(mandate.budgetMicro)
      ? { do: "stop", reason: "over_budget" } : { do: "approve" };
  }
  return mandate.preparations >= MAX_PREPARATIONS ? { do: "stop", reason: "no_terms" } : { do: "prepare" };
}

export const mandateStopMessage: Record<MandateStop, string> = {
  expired: "The one-approval run timed out. Carry on with the next buy below.",
  error: "The run stopped because a step did not go through. Check what happened, then carry on below.",
  loss: "The run stopped: prices moved, and finishing now would lock in a loss. Decide below.",
  failed: "The run stopped because a buy did not go through. Check it below before trying again.",
  unavailable: "The run stopped because buying is not available on this market right now.",
  over_budget: "The run stopped: the next buy would cost more than the amount you approved.",
  no_confirmation: "The run stopped: a buy was sent but is not confirmed yet. Check its status below.",
  no_terms: "The run stopped: fresh terms kept expiring before they could be sent. Carry on below.",
};

type State = { mandate: Mandate | null; stopped: { basketId: string; reason: MandateStop } | null };
let state: State = { mandate: null, stopped: null };
const listeners = new Set<() => void>();
const set = (next: State) => { state = next; listeners.forEach(listener => listener()); };

/** Held in memory only: a reload or a closed tab ends the approval. */
export const mandateStore = {
  subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  snapshot: () => state,
  serverSnapshot: (): State => EMPTY,
  grant(basketId: string, wallet: string, budgetMicro: string, nowMs = Date.now()) {
    set({ mandate: { basketId, wallet, budgetMicro, expiresAtMs: nowMs + MANDATE_LIFETIME_MS, statusChecks: 0, preparations: 0 }, stopped: null });
  },
  /** Counters change without a re-render; the next step reads them fresh. */
  count(kind: "statusChecks" | "preparations") { if (state.mandate) state.mandate[kind]++; },
  stop(reason: MandateStop) { if (state.mandate) set({ mandate: null, stopped: { basketId: state.mandate.basketId, reason } }); },
  finish() { if (state.mandate) set({ mandate: null, stopped: null }); },
  cancel() { set({ mandate: null, stopped: null }); },
};
const EMPTY: State = { mandate: null, stopped: null };
