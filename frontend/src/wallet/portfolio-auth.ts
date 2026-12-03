import { quoteFreshness } from "./quote-freshness";
import { readChallengeMessage } from "./read-auth";
import { requestWalletPurpose } from "./basket-auth";
import { WALLET_READ_SESSION_MS, walletReadSessionMessage } from "@paritypilot/domain/wallet-read";
import { saveReadSession } from "./read-session";
export function requestPortfolioAction(input: Parameters<typeof requestWalletPurpose>[0]) {
  return requestWalletPurpose(input, { challengePath: "/wallet/challenge", path: "/wallet/portfolio", message: readChallengeMessage });
}

export async function openPortfolioReadSession(input: Omit<Parameters<typeof requestWalletPurpose>[0], "body">) {
  const response = await requestWalletPurpose({ ...input, body: { action: "open_read_session" } }, {
    challengePath: "/wallet/challenge", path: "/wallet/portfolio", message: (challenge, expected) => {
      readChallengeMessage(challenge, expected);
      return walletReadSessionMessage(challenge);
    },
  });
  const expiresAt = Date.parse(response?.expiresAt);
  if (response?.wallet !== input.wallet || !/^[A-Za-z0-9_-]{43}$/.test(response?.token) ||
      !Number.isFinite(expiresAt) || expiresAt <= Date.now() || expiresAt - Date.now() > WALLET_READ_SESSION_MS + 5_000) {
    throw new Error("Wallet read session did not match this connection.");
  }
  saveReadSession(input.backend, response);
}
export function currentWalletResult(session: object | null, current: { publicKey: string } | null, wallet: string): boolean {
  return current !== null && session === current && wallet === current.publicKey;
}
export function exitEstimateFresh(observedAt: number | undefined, validUntil: number | undefined, now: number): boolean {
  const status = quoteFreshness(observedAt, validUntil, now);
  return status === "fresh" || status === "expiring";
}
