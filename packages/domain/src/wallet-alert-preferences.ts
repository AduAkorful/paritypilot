import { validTrackingBudget } from "./execution-accounting.js";
import type { WalletReadChallenge } from "./wallet-read.js";
export const ALERT_PREFERENCE_AUTH_PREFIX = "ParityPilot alert settings authorization v1\nPurpose: Read and change my alert settings only; no transactions\n";
export function walletAlertPreferenceMessage(c: WalletReadChallenge): string {
  return [ALERT_PREFERENCE_AUTH_PREFIX.trimEnd(), `Audience: ${c.audience}`, "Cluster: devnet", `Wallet: ${c.wallet}`, "Method: POST", "Path: /wallet/alert-settings", `Body SHA-256: ${c.bodyHash}`, `Expires: ${c.expiresAt}`, `Nonce: ${c.id}`].join("\n");
}


export function validOpportunityBudget(value: unknown): value is string {
  return typeof value === "string" && validTrackingBudget(value) && BigInt(value) >= 3n;
}
