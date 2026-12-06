import { MUSDC_DECIMALS, type TokenAmount } from "./types.js";
import { musdc } from "./surplus.js";
import { supportedOutcomeCount, validLegIndex } from "./outcomes.js";

export type GroupResolution =
  | { kind: "pending" }
  | { kind: "normal"; winningIndex: number }
  | { kind: "cancelled" };
export type ClaimAttemptState =
  | { kind: "none" }
  | { kind: "submitted" | "unknown"; signature: string | null }
  | { kind: "reconciled"; signature: string; slot: bigint };
export type SettlementSnapshot = {
  group: GroupResolution | null;
  legIndex: number;
  /** Number of outcomes in the group. */
  legCount: number;
  leg: { resolved: boolean; winningSide: "yes" | "no" | null } | null;
  yesBalance: TokenAmount | null;
  noBalance: TokenAmount | null;
  claim: ClaimAttemptState;
  observedAtUnix: number;
  /** Minimum slot covering the group, leg and both balance reads, not a later RPC slot. */
  minContextSlot: bigint;
};
export type SettlementView = {
  status: "data_unavailable" | "stale" | "inconsistent" | "pending_resolution" | "pending_finalization" | "claim_submitted" | "claim_unknown" | "claim_candidate" | "no_winning_balance" | "already_claimed";
  estimatedClaim: TokenAmount | null;
  /** No signing capability is implied by this read-only classification. */
  claimEnabled: false;
};

/** Classifies a trusted, chain-derived snapshot; never submits or confirms a claim. */
export function classifySettlement(snapshot: SettlementSnapshot, nowUnix: number, maxAgeSeconds: number): SettlementView {
  const view = (status: SettlementView["status"], estimatedClaim: TokenAmount | null = null): SettlementView => ({ status, estimatedClaim, claimEnabled: false });
  if (!Number.isSafeInteger(nowUnix) || !Number.isSafeInteger(snapshot.observedAtUnix) || !Number.isSafeInteger(maxAgeSeconds) || maxAgeSeconds < 0 || snapshot.observedAtUnix > nowUnix || snapshot.minContextSlot < 0n) return view("data_unavailable");
  if (nowUnix - snapshot.observedAtUnix > maxAgeSeconds) return view("stale");
  if (!snapshot.group || !snapshot.leg || !validBalance(snapshot.yesBalance) || !validBalance(snapshot.noBalance)) return view("data_unavailable");
  if (!supportedOutcomeCount(snapshot.legCount) || !validLegIndex(snapshot.legIndex, snapshot.legCount)) return view("inconsistent");
  if (snapshot.claim.kind === "submitted") return view("claim_submitted");
  if (snapshot.claim.kind === "unknown") return view("claim_unknown");
  if (snapshot.claim.kind === "reconciled" && (!snapshot.claim.signature || snapshot.claim.slot < 0n || snapshot.claim.slot >= snapshot.minContextSlot)) return view("data_unavailable");
  if (snapshot.group.kind === "pending") return snapshot.leg.resolved || snapshot.leg.winningSide !== null ? view("inconsistent") : view("pending_resolution");
  if (!snapshot.leg.resolved) return snapshot.leg.winningSide !== null ? view("inconsistent") : view("pending_finalization");
  const expected = snapshot.group.kind === "cancelled" ? "no" : snapshot.group.kind === "normal" && validLegIndex(snapshot.group.winningIndex, snapshot.legCount) ? (snapshot.group.winningIndex === snapshot.legIndex ? "yes" : "no") : null;
  if (!expected || snapshot.leg.winningSide !== expected) return view("inconsistent");
  const yes = snapshot.yesBalance!.amount;
  const no = snapshot.noBalance!.amount;
  if (snapshot.claim.kind === "reconciled" && yes === 0n && no === 0n) return view("already_claimed");
  const winner = expected === "yes" ? yes : no;
  return winner > 0n ? view("claim_candidate", musdc(winner)) : view("no_winning_balance");
}
function validBalance(balance: TokenAmount | null): balance is TokenAmount {
  return balance !== null && typeof balance.amount === "bigint" && balance.amount >= 0n && balance.decimals === MUSDC_DECIMALS && typeof balance.symbol === "string" && balance.symbol.length > 0;
}
