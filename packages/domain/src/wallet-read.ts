export type WalletReadChallenge = { id: string; wallet: string; bodyHash: string; audience: string; cluster: "devnet"; expiresAt: string };
export function walletReadMessage(c: WalletReadChallenge): string {
  return ["ParityPilot wallet read authorization v1", "Purpose: Read portfolio and activity only", `Audience: ${c.audience}`, "Cluster: devnet", `Wallet: ${c.wallet}`, "Method: POST", "Path: /wallet/portfolio", `Body SHA-256: ${c.bodyHash}`, `Expires: ${c.expiresAt}`, `Nonce: ${c.id}`].join("\n");
}

export const WALLET_READ_SESSION_MS = 30 * 60_000;
export function walletReadSessionMessage(c: WalletReadChallenge): string {
  return walletReadMessage(c).replace("Read portfolio and activity only", "Allow this browser to read wallet data for 30 minutes. No trading or wallet changes.");
}

export function isWalletSessionRead(path: string, action: unknown): boolean {
  switch (path) {
    case "/wallet/portfolio": return ["positions", "activity", "discover", "lp_discover", "lp_position", "exit_quote"].includes(String(action));
    case "/wallet/baskets": return action === "list" || action === "inspect" || action === "estimate_basket_exit";
    case "/wallet/settlement": return action === "read";
    case "/wallet/notifications": return action === "list";
    case "/wallet/alert-settings": return action === "read";
    default: return false;
  }
}
