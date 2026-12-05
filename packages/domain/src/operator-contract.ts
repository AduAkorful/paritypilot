import type { ApprovalStatus, CatalogDecision, ObservedGroup } from "./catalog.js";
import type { MarketReview } from "./scanner-contract.js";
import type { GroupQuote } from "./scanner.js";
import type { SourceClassification } from "./types.js";

export type OperatorChallenge = {
  id: string; operator: string; method: "POST"; path: string; bodyHash: string; audience: string; cluster: "devnet"; expiresAt: string;
};
export type CatalogReviewRecord = {
  groupAddress: string; programId: string; authority: string; groupId: string; name: string;
  outcomeLabels: string[]; legAddresses: string[]; startUnix: number; endUnix: number; source: SourceClassification;
  approvalStatus: ApprovalStatus; decisionVersion: number; approvedFingerprint: string | null; observation: ObservedGroup | null;
  latest: CatalogDecision | null; quote: GroupQuote | null;
  /** When the market was first seen resolved, if that change was observed. */
  resolvedSeenUnix?: number | null;
};
export type CatalogReviewDecision = {
  rulesNote: string; riskNote: string; decisionVersion: number; observedFingerprint: string | null;
} & (
  | { status: "approved"; reviewEvidence: MarketReview }
  | { status: "candidate" | "suspended" }
);
export type OperatorReadinessReport = {
  at: string;
  cluster: string;
  readOnlyReady: boolean;
  tradingReady: boolean;
  claimsReady: boolean;
  storage: { available: boolean; migration: string | null };
  rpc: { devnetVerified: boolean };
  authorization: { operator: boolean; wallet: boolean };
  catalog: { fresh: boolean; ageSeconds: number | null; approvedGroups: number | null };
  reconciliation: { unresolvedAttempts: number | null; reservations: number | null; unresolvedClaims: number | null };
  expiredChallenges: Record<string, number> | null;
  releaseGates: string[];
};

const actions = new Set([
  "/operations/analytics", "/operations/activity-classification", "/operations/readiness", "/operations/prune-expired-challenges",
  "/catalog/review-queue", "/catalog/register", "/catalog/refresh",
]);
export function allowedOperatorAction(method: string, path: string): boolean {
  return method === "POST" && (actions.has(path) || /^\/catalog\/[1-9A-HJ-NP-Za-km-z]{32,44}\/decision$/.test(path));
}
export function operatorChallengeMessage(c: OperatorChallenge): string {
  return ["ParityPilot operator authorization v1", `Audience: ${c.audience}`, `Cluster: ${c.cluster}`, `Operator: ${c.operator}`, `Method: ${c.method}`, `Path: ${c.path}`, `Body SHA-256: ${c.bodyHash}`, `Expires: ${c.expiresAt}`, `Nonce: ${c.id}`].join("\n");
}
