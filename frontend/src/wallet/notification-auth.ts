import { walletNotificationMessage, type WalletNotificationChallenge } from "@paritypilot/domain/wallet-notifications";
import { readChallengeMessage } from "./read-auth";
import { requestWalletPurpose } from "./basket-auth";
export function notificationChallengeMessage(c: WalletNotificationChallenge, expected: { wallet: string; audience: string; bodyHash: string }, now = Date.now()) {
  readChallengeMessage(c, expected, now); return walletNotificationMessage(c);
}
export function requestNotifications(input: { backend: string; wallet: string; body: Record<string, unknown>; signal: AbortSignal; sign: (message: string) => Promise<Uint8Array> }) {
  return requestWalletPurpose(input, { challengePath: "/wallet/notifications/challenge", path: "/wallet/notifications", message: notificationChallengeMessage });
}
