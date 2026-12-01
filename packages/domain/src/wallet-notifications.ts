import type { WalletReadChallenge } from "./wallet-read.js";
export type WalletNotificationChallenge = WalletReadChallenge;
export const NOTIFICATION_AUTH_PREFIX = "ParityPilot notification authorization v1\nPurpose: Read and acknowledge my notifications only; no transactions\n";
export function walletNotificationMessage(c: WalletNotificationChallenge): string {
  return [NOTIFICATION_AUTH_PREFIX.trimEnd(), `Audience: ${c.audience}`, "Cluster: devnet", `Wallet: ${c.wallet}`, "Method: POST", "Path: /wallet/notifications", `Body SHA-256: ${c.bodyHash}`, `Expires: ${c.expiresAt}`, `Nonce: ${c.id}`].join("\n");
}
