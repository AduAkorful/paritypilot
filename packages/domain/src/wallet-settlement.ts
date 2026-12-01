import type { WalletReadChallenge } from "./wallet-read.js";
export type WalletSettlementChallenge = WalletReadChallenge;
export const SETTLEMENT_AUTH_PREFIX = "ParityPilot settlement read authorization v1\nPurpose: Read settlement and allocation previews only; no claims or transactions\n";
export function walletSettlementMessage(c: WalletSettlementChallenge): string {
  return [SETTLEMENT_AUTH_PREFIX.trimEnd(), `Audience: ${c.audience}`, "Cluster: devnet", `Wallet: ${c.wallet}`, "Method: POST", "Path: /wallet/settlement", `Body SHA-256: ${c.bodyHash}`, `Expires: ${c.expiresAt}`, `Nonce: ${c.id}`].join("\n");
}

export const CLAIM_AUTH_PREFIX = "ParityPilot claim session authorization v1\nPurpose: Prepare and reconcile devnet claims; each transaction requires its own wallet signature\n";
export function walletClaimMessage(c: WalletSettlementChallenge): string {
  return [CLAIM_AUTH_PREFIX.trimEnd(), `Audience: ${c.audience}`, "Cluster: devnet", `Wallet: ${c.wallet}`, "Method: POST", "Path: /wallet/claims", `Body SHA-256: ${c.bodyHash}`, `Expires: ${c.expiresAt}`, `Nonce: ${c.id}`].join("\n");
}
