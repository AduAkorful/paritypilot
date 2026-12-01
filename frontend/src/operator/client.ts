import { PublicKey } from "@solana/web3.js";
import {
  allowedOperatorAction, operatorChallengeMessage, type CatalogReviewDecision, type CatalogReviewRecord,
  type ActivityCategory, type ActivityClassification, type AnalyticsReport, type MarketHistoryWindow,
  type OperatorChallenge, type OperatorReadinessReport, type ScannerRow, type SourceClassification,
} from "@paritypilot/domain";
import { backendOrigin } from "../backend-origin";

type Session = {
  backend: string; operator: string; signal: AbortSignal; isCurrent: () => boolean;
  sign: (message: string) => Promise<Uint8Array>;
};

function canonicalAddress(value: string) {
  if (new PublicKey(value).toBase58() !== value) throw new Error("Expected a canonical Solana address.");
  return value;
}

async function request<T>(session: Session, path: string, data: Record<string, unknown> = {}): Promise<T> {
  const origin = backendOrigin(session.backend);
  const operator = canonicalAddress(session.operator);
  if (!allowedOperatorAction("POST", path) || !session.isCurrent() || session.signal.aborted) throw new Error("Operator request unavailable.");
  const body = JSON.stringify(data);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
  const bodyHash = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
  const post = async (at: string, payload: string, headers: Record<string, string> = {}) => {
    const response = await fetch(origin + at, {
      method: "POST", headers: { "content-type": "application/json", ...headers }, body: payload,
      signal: session.signal, redirect: "error", cache: "no-store",
    });
    if (!response.ok) {
      const result = await response.json().catch(() => null) as { error?: unknown } | null;
      throw new Error(typeof result?.error === "string" ? result.error : `Operator request failed (${response.status}).`);
    }
    const result = await response.json();
    if (!session.isCurrent() || session.signal.aborted) throw new Error("Operator session changed.");
    return result;
  };
  const { challenge } = await post("/operator/challenge", JSON.stringify({ operator, method: "POST", path, bodyHash })) as { challenge?: OperatorChallenge };
  const expiresAt = Date.parse(challenge?.expiresAt ?? "");
  const remaining = expiresAt - Date.now();
  if (!challenge || challenge.operator !== operator || challenge.method !== "POST" || challenge.path !== path ||
      challenge.bodyHash !== bodyHash || challenge.audience !== origin || challenge.cluster !== "devnet" ||
      !/^[A-Za-z0-9_-]{43}$/.test(challenge.id) || !Number.isFinite(remaining) || remaining <= 0 || remaining > 125_000) {
    throw new Error("Operator challenge does not match the request.");
  }
  const signature = await session.sign(operatorChallengeMessage(challenge));
  if (signature.length !== 64 || !session.isCurrent() || session.signal.aborted || Date.now() >= expiresAt) {
    throw new Error("Operator approval expired or changed.");
  }
  return post(path, body, {
    "x-operator-pubkey": operator, "x-operator-challenge": challenge.id,
    "x-operator-signature": btoa(String.fromCharCode(...signature)),
  }) as Promise<T>;
}

export function readReviewQueue(session: Session): Promise<{ groups: CatalogReviewRecord[] }> {
  return request(session, "/catalog/review-queue");
}
export function refreshReviewedCatalog(session: Session): Promise<{ ok: true }> {
  return request(session, "/catalog/refresh");
}
export function registerMarketForReview(session: Session, groupAddress: string, source: SourceClassification): Promise<ScannerRow> {
  return request(session, "/catalog/register", { groupAddress: canonicalAddress(groupAddress), source });
}
export function reviewMarket(session: Session, groupAddress: string, decision: CatalogReviewDecision): Promise<ScannerRow> {
  return request(session, `/catalog/${canonicalAddress(groupAddress)}/decision`, decision);
}
export function readOperatorReadiness(session: Session): Promise<OperatorReadinessReport> {
  return request(session, "/operations/readiness");
}

export async function readOperatorAnalytics(
  session: Session, options: { window?: MarketHistoryWindow; group?: string } = {},
): Promise<AnalyticsReport> {
  const { window = "24h", group } = options;
  if (!["24h", "7d", "30d"].includes(window)) throw new Error("Choose a supported history range.");
  const result = await request<AnalyticsReport>(session, "/operations/analytics", {
    window, group: group === undefined ? undefined : canonicalAddress(group),
  });
  const historyMatches = group === undefined ? result?.groupHistory === null :
    result?.groupHistory?.groupAddress === group && result.groupHistory.window === window &&
    result.groupHistory.coverage === "collected_observations_only" && Array.isArray(result.groupHistory.series);
  if (!result || result.window !== window || !historyMatches || result.executionEnabled !== false ||
      result.marketCoverage !== "collected_observations_only" || !Array.isArray(result.groups) ||
      !Array.isArray(result.marketObservations) || !Array.isArray(result.classificationAudit) ||
      result.activity?.coverage !== "latest_imported_receipts_all_time" || !Array.isArray(result.activity.categories)) {
    throw new Error("Analytics response did not match the requested market and history range.");
  }
  return result;
}

export async function classifyWalletActivity(
  session: Session, wallet: string, category: ActivityCategory, reason: string,
): Promise<ActivityClassification> {
  const result = await request<ActivityClassification>(session, "/operations/activity-classification", {
    wallet: canonicalAddress(wallet), category, reason,
  });
  if (result?.wallet !== wallet || result.category !== category ||
      result.classificationBasis !== "operator_declaration" || result.audited !== true) {
    throw new Error("Activity classification response did not match the request.");
  }
  return result;
}
