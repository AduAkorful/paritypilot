export type WalletReadChallenge = { id: string; wallet: string; bodyHash: string; audience: string; cluster: "devnet"; expiresAt: string };
export function walletReadMessage(c: WalletReadChallenge): string {
  return ["ParityPilot wallet read authorization v1", "Purpose: Read portfolio and activity only", `Audience: ${c.audience}`, "Cluster: devnet", `Wallet: ${c.wallet}`, "Method: POST", "Path: /wallet/portfolio", `Body SHA-256: ${c.bodyHash}`, `Expires: ${c.expiresAt}`, `Nonce: ${c.id}`].join("\n");
}
