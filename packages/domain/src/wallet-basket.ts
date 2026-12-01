import type { WalletReadChallenge } from "./wallet-read.js";
export type WalletBasketChallenge = WalletReadChallenge;
export const BASKET_AUTH_PREFIX = "ParityPilot basket tracking authorization v1\nPurpose: Manage basket tracking only; no transaction sending\n";
export function walletBasketMessage(c: WalletBasketChallenge): string {
  return [BASKET_AUTH_PREFIX.trimEnd(), `Audience: ${c.audience}`, "Cluster: devnet", `Wallet: ${c.wallet}`, "Method: POST", "Path: /wallet/baskets", `Body SHA-256: ${c.bodyHash}`, `Expires: ${c.expiresAt}`, `Nonce: ${c.id}`].join("\n");
}
