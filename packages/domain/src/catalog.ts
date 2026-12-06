import { supportedOutcomeCount, validLegIndex } from "./outcomes.js";
import type { SourceClassification } from "./types.js";

/** Regular markets stop being tradeable this long before expiry. */
export const REGULAR_CUTOFF_SECONDS = 15 * 60;
/** A scanner row older than this is not a fresh chain snapshot. */
export const SCANNER_MAX_AGE_SECONDS = 15;
/** GroupMarket.winningLeg while the group is unresolved. */
export const UNRESOLVED_WINNING_LEG = 255;
const SYSTEM_PROGRAM = "11111111111111111111111111111111";

export type CatalogReason =
  | "wrong_program"
  | "wrong_collateral"
  | "leg_count"
  | "duplicate_leg"
  | "missing_leg"
  | "leg_group_mismatch"
  | "expiry_inconsistent"
  | "lifecycle_closed"
  | "resolution_inconsistent"
  | "pending_start"
  | "regular_cutoff"
  | "stale_snapshot"
  | "structure_changed"
  | "account_missing"
  | "unobserved"
  | "quote_unvalidated"
  | "unapproved"
  | "suspended"
  | "chain_halted";

export type CatalogLane = "regular" | "short_expiry_demo";
export type ApprovalStatus = "candidate" | "approved" | "suspended";

export type ObservedLeg = {
  address: string;
  groupAddress: string;
  collateralMint: string;
  endUnix: number;
  resolved: boolean;
  winningSide?: "yes" | "no" | null;
  label: string;
};

export type ObservedGroup = {
  programId: string;
  groupAddress: string;
  authority: string;
  groupId: string;
  name: string;
  startUnix: number;
  endUnix: number;
  resolved: boolean;
  winningLeg: number;
  legs: ObservedLeg[];
  slot: string;
  observedAtUnix: number;
};

export type CatalogPolicy = {
  programId: string;
  collateralMint: string;
  nowUnix: number;
  source: SourceClassification;
  approval: ApprovalStatus;
  approvedFingerprint: string | null;
  quoteValidated: boolean;
  chainHalted: boolean;
  /** Set when a previously seen account disappeared from a successful read. */
  accountMissing?: boolean;
};

export type CatalogDecision = {
  integrityOk: boolean;
  executable: boolean;
  lane: CatalogLane;
  reasons: CatalogReason[];
  fingerprint: string;
  observedAtUnix: number;
  slot: string;
};

const INTEGRITY_REASONS = new Set<CatalogReason>([
  "wrong_program",
  "wrong_collateral",
  "leg_count",
  "duplicate_leg",
  "missing_leg",
  "leg_group_mismatch",
  "expiry_inconsistent",
  "lifecycle_closed",
  "resolution_inconsistent",
  "pending_start",
  "regular_cutoff",
  "stale_snapshot",
  "structure_changed",
  "account_missing",
  "unobserved",
  "chain_halted",
]);

export function groupFingerprint(group: ObservedGroup): string {
  const legs = group.legs
    .map((leg) => `${leg.address}:${leg.groupAddress}:${leg.collateralMint}:${leg.endUnix}`)
    .join(",");
  return [
    group.programId,
    group.authority,
    group.endUnix,
    group.resolved ? "1" : "0",
    group.winningLeg,
    legs,
  ].join("|");
}

export function classifyGroup(group: ObservedGroup, policy: CatalogPolicy): CatalogDecision {
  const reasons: CatalogReason[] = [];
  const duration = group.endUnix - group.startUnix;
  const lane: CatalogLane =
    policy.source === "controlled_demo" && duration > 0 && duration <= REGULAR_CUTOFF_SECONDS
      ? "short_expiry_demo"
      : "regular";
  const fingerprint = groupFingerprint(group);

  if (policy.chainHalted) reasons.push("chain_halted");
  if (policy.accountMissing) reasons.push("account_missing");
  if (group.programId !== policy.programId) reasons.push("wrong_program");
  if (!supportedOutcomeCount(group.legs.length)) reasons.push("leg_count");

  const addresses = group.legs.map((leg) => leg.address);
  if (addresses.some((address) => address.length === 0 || address === SYSTEM_PROGRAM)) {
    reasons.push("missing_leg");
  }
  if (new Set(addresses.filter((address) => address.length > 0)).size !== addresses.filter((a) => a.length > 0).length) {
    reasons.push("duplicate_leg");
  }
  if (group.legs.some((leg) => leg.groupAddress !== group.groupAddress)) reasons.push("leg_group_mismatch");
  if (group.legs.some((leg) => leg.collateralMint !== policy.collateralMint)) reasons.push("wrong_collateral");
  if (group.legs.some((leg) => leg.endUnix !== group.endUnix)) reasons.push("expiry_inconsistent");

  if (policy.nowUnix < group.startUnix) reasons.push("pending_start");
  const expired = policy.nowUnix >= group.endUnix;
  const resolved = group.resolved || group.legs.some((leg) => leg.resolved);
  if (expired || resolved) reasons.push("lifecycle_closed");
  const winningUnresolved = group.winningLeg === UNRESOLVED_WINNING_LEG;
  const validResolvedWinner = winningUnresolved || validLegIndex(group.winningLeg, group.legs.length);
  if (group.resolved ? !validResolvedWinner : !winningUnresolved || group.legs.some(leg => leg.resolved)) reasons.push("resolution_inconsistent");

  if (
    lane === "regular" &&
    !expired &&
    !resolved &&
    policy.nowUnix >= group.endUnix - REGULAR_CUTOFF_SECONDS
  ) {
    reasons.push("regular_cutoff");
  }
  const snapshotAge = policy.nowUnix - group.observedAtUnix;
  if (!Number.isFinite(snapshotAge) || snapshotAge < 0 || snapshotAge > SCANNER_MAX_AGE_SECONDS) reasons.push("stale_snapshot");
  if (
    policy.approval === "approved" &&
    policy.approvedFingerprint !== null &&
    policy.approvedFingerprint !== fingerprint
  ) {
    reasons.push("structure_changed");
  }

  const integrityOk = reasons.every((reason) => !INTEGRITY_REASONS.has(reason));
  if (policy.approval === "suspended") reasons.push("suspended");
  if (policy.approval !== "approved") reasons.push("unapproved");
  if (!policy.quoteValidated) reasons.push("quote_unvalidated");

  return {
    integrityOk,
    executable: integrityOk && policy.approval === "approved" && policy.quoteValidated,
    lane,
    reasons,
    fingerprint,
    observedAtUnix: group.observedAtUnix,
    slot: group.slot,
  };
}
