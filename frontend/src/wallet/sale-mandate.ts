/**
 * One approval to sell everything a basket holds. The sales cannot share a transaction (three swaps alone
 * need more than Solana's compute limit), so the holder approves a minimum total once and the page sends the
 * sales one after another. Each sale is prepared with a fresh price and carries its own minimum. The run stops
 * before any sale that would leave the total below what was approved.
 */
export const SALE_MANDATE_LIFETIME_MS = 8 * 60_000;
// Up to eight outcomes, each with room for a few fresh prices.
const MAX_PREPARATIONS = 24;
const MAX_STATUS_CHECKS = 12;
/** Room for prices to drift between the approval and the last sale, in hundredths of a percent. */
const FLOOR_TOLERANCE_BPS = 100n;

export type SaleMandate = {
  basketId: string; wallet: string; floorMicro: string; expiresAtMs: number;
  /** The minimums of the sales already confirmed under this approval. */
  securedMicro: string; preparations: number; statusChecks: number;
};

export type SaleStop = "expired" | "error" | "below_floor" | "unavailable" | "pending" | "no_terms";

export type SaleView = {
  nowMs: number; busy: boolean; error: boolean;
  /** A transaction is sent and not confirmed yet. */
  interrupted: boolean;
  /** Outcomes that still have something to sell. */
  remaining: readonly number[];
  availabilityLoading: boolean;
  prepared: { leg: number; minimumMicro: string; expired: boolean } | null;
  /** Current quoted minimum for each outcome still held, or null while no current quote exists. */
  quotedMinimums: Readonly<Record<number, string>> | null;
};

export type SaleStep = { do: "done" | "wait" | "approve" | "check_status" } | { do: "prepare"; leg: number } | { do: "stop"; reason: SaleStop };

/** The minimum total a holder approves: the quoted minimum less a little room for prices to move during the run. */
export function saleFloor(quotedMinimumMicro: string): string {
  return ((BigInt(quotedMinimumMicro) * (10_000n - FLOOR_TOLERANCE_BPS)) / 10_000n).toString();
}

/** Decides the single next action. It never approves a sale that would leave the total below the approved floor. */
export function nextSaleStep(mandate: SaleMandate, view: SaleView): SaleStep {
  if (view.busy) return { do: "wait" };
  if (view.error) return { do: "stop", reason: "error" };
  if (view.interrupted) return mandate.statusChecks >= MAX_STATUS_CHECKS ? { do: "stop", reason: "pending" } : { do: "check_status" };
  if (view.remaining.length === 0) return { do: "done" };
  if (view.nowMs >= mandate.expiresAtMs) return { do: "stop", reason: "expired" };
  if (view.prepared && !view.prepared.expired && view.remaining.includes(view.prepared.leg)) {
    if (!view.quotedMinimums) return { do: "wait" };
    let total = BigInt(mandate.securedMicro) + BigInt(view.prepared.minimumMicro);
    for (const leg of view.remaining) {
      if (leg === view.prepared.leg) continue;
      const quoted = view.quotedMinimums[leg];
      if (quoted === undefined) return { do: "stop", reason: "unavailable" };
      total += BigInt(quoted);
    }
    return total < BigInt(mandate.floorMicro) ? { do: "stop", reason: "below_floor" } : { do: "approve" };
  }
  if (view.availabilityLoading) return { do: "wait" };
  return mandate.preparations >= MAX_PREPARATIONS ? { do: "stop", reason: "no_terms" } : { do: "prepare", leg: view.remaining[0]! };
}

export const saleStopMessage: Record<SaleStop, string> = {
  expired: "The sale timed out before everything was sold. Sell what is left below.",
  error: "The sale stopped because a step did not go through. Check what happened, then sell what is left below.",
  below_floor: "The sale stopped: prices moved, and the total would have come in under the minimum you approved. Nothing more was sold.",
  unavailable: "The sale stopped because there is no current price for one of the outcomes.",
  pending: "The sale stopped: a transaction was sent but is not confirmed yet. Check its status first.",
  no_terms: "The sale stopped: fresh terms kept expiring before they could be sent. Sell what is left below.",
};

type State = { mandate: SaleMandate | null; stopped: { basketId: string; reason: SaleStop } | null };
const EMPTY: State = { mandate: null, stopped: null };
let state: State = EMPTY;
const listeners = new Set<() => void>();
const set = (next: State) => { state = next; listeners.forEach(listener => listener()); };

/** Held in memory only: a reload or a closed tab ends the approval. */
export const saleMandateStore = {
  subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  snapshot: () => state,
  serverSnapshot: (): State => EMPTY,
  grant(basketId: string, wallet: string, floorMicro: string, nowMs = Date.now()) {
    set({ mandate: { basketId, wallet, floorMicro, expiresAtMs: nowMs + SALE_MANDATE_LIFETIME_MS, securedMicro: "0", preparations: 0, statusChecks: 0 }, stopped: null });
  },
  /** Counters change without a re-render; the next step reads them fresh. */
  prepared() { if (state.mandate) state.mandate.preparations++; },
  checked() { if (state.mandate) state.mandate.statusChecks++; },
  secured(minimumMicro: string) { if (state.mandate) state.mandate.securedMicro = (BigInt(state.mandate.securedMicro) + BigInt(minimumMicro)).toString(); },
  stop(reason: SaleStop) { if (state.mandate) set({ mandate: null, stopped: { basketId: state.mandate.basketId, reason } }); },
  finish() { if (state.mandate) set(EMPTY); },
  cancel() { set(EMPTY); },
};
