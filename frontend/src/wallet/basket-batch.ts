import type { SignedBuy } from "./manual-trade";

/**
 * One wallet prompt for several buys of a basket. A browser wallet signs up to four buys at once; the page
 * then sends them one at a time, each after the one before it has confirmed, and the server checks each
 * again before it goes out. If one is not sent, the ones signed after it are discarded and the holder is
 * asked again. Signed transactions expire about a minute after they are prepared, which is why a long
 * basket takes more than one prompt.
 */
export type SignedBatch = {
  basketId: string; wallet: string;
  /** How many buys the approval covered, for "buy 2 of 4". */
  size: number;
  /** After this the buys still waiting can no longer be sent. */
  sendByMs: number;
  /** Buys not sent yet, in the order they will be sent. */
  buys: SignedBuy[];
  statusChecks: number;
};

const MAX_STATUS_CHECKS = 12;

export type BatchStop = "expired" | "error" | "failed" | "unavailable" | "no_confirmation" | "out_of_step" | "cancelled";

export type BatchView = {
  nowMs: number; finished: boolean; busy: boolean; error: boolean;
  /** The leg the basket expects next, and whether it is ready for a buy. */
  activeLeg: number; activeReady: boolean;
  /** The next leg's last attempt failed or has an unknown result. */
  legNeedsDecision: boolean;
  needsStatusCheck: boolean; canPrepare: boolean; availabilityLoading: boolean;
};

export type BatchStep = { do: "done" | "wait" | "check_status" } | { do: "send"; buy: SignedBuy } | { do: "stop"; reason: BatchStop };

/** Decides the single next action for the signed buys still waiting. It only ever sends the buy the basket expects next. */
export function nextBatchStep(batch: SignedBatch, view: BatchView): BatchStep {
  if (view.finished) return { do: "done" };
  if (view.busy) return { do: "wait" };
  if (view.error) return { do: "stop", reason: "error" };
  if (view.needsStatusCheck) {
    return batch.statusChecks >= MAX_STATUS_CHECKS ? { do: "stop", reason: "no_confirmation" } : { do: "check_status" };
  }
  if (view.legNeedsDecision) return { do: "stop", reason: "failed" };
  const buy = batch.buys[0];
  if (!buy) return { do: "done" };
  if (buy.leg !== view.activeLeg) return { do: "stop", reason: "out_of_step" };
  if (view.nowMs >= batch.sendByMs) return { do: "stop", reason: "expired" };
  if (!view.canPrepare) return view.availabilityLoading ? { do: "wait" } : { do: "stop", reason: "unavailable" };
  return view.activeReady ? { do: "send", buy } : { do: "wait" };
}

export const batchStopMessage: Record<BatchStop, string> = {
  expired: "The approval expired before every buy could be sent. The remaining buys were not sent. Approve them again below.",
  error: "A buy was not sent, so the ones signed after it were not sent either. Check what happened, then approve the remaining buys again.",
  failed: "A buy did not go through, so the ones signed after it were not sent. Check it below before trying again.",
  unavailable: "Buying is not available on this market right now, so the remaining buys were not sent.",
  no_confirmation: "A buy was sent but is not confirmed yet, so the ones after it were not sent. Check its status below.",
  out_of_step: "The basket changed while the buys were being sent, so the remaining ones were not sent. Approve them again below.",
  cancelled: "You stopped the run. The remaining buys were not sent.",
};

type State = { batch: SignedBatch | null; stopped: { basketId: string; reason: BatchStop } | null };
const EMPTY: State = { batch: null, stopped: null };
const KEY = "paritypilot.basket.batch";
let state: State = EMPTY;
let restored = false;
const listeners = new Set<() => void>();

function persist(batch: SignedBatch | null) {
  try {
    if (batch && batch.buys.length > 0) sessionStorage.setItem(KEY, JSON.stringify(batch));
    else sessionStorage.removeItem(KEY);
  } catch { /* Private browsing: the run still works until the page is reloaded. */ }
}
const set = (next: State) => { state = next; persist(next.batch); listeners.forEach(listener => listener()); };

function readStored(raw: string | null, nowMs: number): SignedBatch | null {
  if (!raw) return null;
  const value = JSON.parse(raw) as Partial<SignedBatch> | null;
  if (!value || typeof value.basketId !== "string" || typeof value.wallet !== "string" || !Number.isSafeInteger(value.size) ||
      !Number.isSafeInteger(value.sendByMs) || (value.sendByMs as number) <= nowMs || !Array.isArray(value.buys) || value.buys.length === 0 ||
      value.buys.some(buy => !buy || !Number.isSafeInteger(buy.leg) || typeof buy.attemptId !== "string" || typeof buy.signedTransaction !== "string" ||
        typeof buy.inputMicro !== "string" || typeof buy.transactionProof !== "boolean")) return null;
  return { basketId: value.basketId, wallet: value.wallet, size: value.size as number, sendByMs: value.sendByMs as number, buys: value.buys, statusChecks: 0 };
}

/**
 * Signed buys wait here between sends. They are kept for this tab (session storage) so a reload can carry on
 * with them; they are already signed for exact terms and expire on their own within about a minute.
 */
export const batchStore = {
  subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  snapshot: () => state,
  serverSnapshot: (): State => EMPTY,
  /** Picks up signed buys left by a reload, once, if they can still be sent. */
  restore(nowMs = Date.now()) {
    if (restored || typeof sessionStorage === "undefined") return;
    restored = true;
    try {
      const batch = readStored(sessionStorage.getItem(KEY), nowMs);
      if (batch && !state.batch) set({ batch, stopped: null });
      else if (!batch) sessionStorage.removeItem(KEY);
    } catch { /* Unreadable saved state: nothing to carry on with. */ }
  },
  hold(batch: Omit<SignedBatch, "statusChecks">) { set({ batch: { ...batch, statusChecks: 0 }, stopped: null }); },
  /** A buy went to the server; it is never sent twice from here. */
  sent(attemptId: string) {
    if (state.batch) set({ batch: { ...state.batch, buys: state.batch.buys.filter(buy => buy.attemptId !== attemptId) }, stopped: null });
  },
  /** Counters change without a re-render; the next step reads them fresh. */
  countStatusCheck() { if (state.batch) state.batch.statusChecks++; },
  stop(reason: BatchStop) { if (state.batch) set({ batch: null, stopped: { basketId: state.batch.basketId, reason } }); },
  finish() { if (state.batch) set({ batch: null, stopped: null }); },
  clearStopped() { if (state.stopped) set({ ...state, stopped: null }); },
};

/** A test switch: lets the guest wallet take the batch path, which it does not need, so the path can be exercised without a browser wallet. */
export function guestBatchTesting(): boolean {
  try { return typeof localStorage !== "undefined" && localStorage.getItem("paritypilot.batch.guest") === "1"; } catch { return false; }
}
