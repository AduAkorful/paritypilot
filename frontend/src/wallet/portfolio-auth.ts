import { quoteFreshness } from "./quote-freshness";
import { readChallengeMessage } from "./read-auth";
import { requestWalletPurpose } from "./basket-auth";
export function requestPortfolioAction(input: Parameters<typeof requestWalletPurpose>[0]) {
  return requestWalletPurpose(input, { challengePath: "/wallet/challenge", path: "/wallet/portfolio", message: readChallengeMessage });
}
export function currentWalletResult(session: object | null, current: { publicKey: string } | null, wallet: string): boolean {
  return current !== null && session === current && wallet === current.publicKey;
}
export function exitEstimateFresh(observedAt: number | undefined, validUntil: number | undefined, now: number): boolean {
  const status = quoteFreshness(observedAt, validUntil, now);
  return status === "fresh" || status === "expiring";
}
