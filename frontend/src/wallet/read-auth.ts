import { browserWalletCredential } from "./browser-scope";
import { ALERT_PREFERENCE_AUTH_PREFIX } from "@paritypilot/domain/wallet-alert-preferences";
import { NOTIFICATION_AUTH_PREFIX } from "@paritypilot/domain/wallet-notifications";
import { CLAIM_AUTH_PREFIX, SETTLEMENT_AUTH_PREFIX } from "@paritypilot/domain/wallet-settlement";
import { BASKET_AUTH_PREFIX } from "@paritypilot/domain/wallet-basket";
import { walletReadMessage, type WalletReadChallenge } from "@paritypilot/domain/wallet-read";

export async function signGuestRead(secret: Uint8Array, message: string): Promise<Uint8Array> {
  return signGuestPurpose(secret, message, "ParityPilot wallet read authorization v1\nPurpose: Read portfolio and activity only\n");
}
export async function signGuestBasket(secret: Uint8Array, message: string): Promise<Uint8Array> {
  return signGuestPurpose(secret, message, BASKET_AUTH_PREFIX);
}
export async function signGuestSettlement(secret: Uint8Array, message: string): Promise<Uint8Array> {
  return signGuestPurpose(secret, message, SETTLEMENT_AUTH_PREFIX);
}
export async function signGuestClaim(secret: Uint8Array, message: string): Promise<Uint8Array> {
  return signGuestPurpose(secret, message, CLAIM_AUTH_PREFIX);
}
export async function signGuestNotifications(secret: Uint8Array, message: string): Promise<Uint8Array> {
  return signGuestPurpose(secret, message, NOTIFICATION_AUTH_PREFIX);
}
export async function signGuestAlertPreferences(secret: Uint8Array, message: string): Promise<Uint8Array> {
  return signGuestPurpose(secret, message, ALERT_PREFERENCE_AUTH_PREFIX);
}
export async function signGuestOperator(secret: Uint8Array, message: string): Promise<Uint8Array> {
  return signGuestPurpose(secret, message, "ParityPilot operator authorization v1\n");
}
async function signGuestPurpose(secret: Uint8Array, message: string, prefix: string): Promise<Uint8Array> {
  if (secret.length !== 64 || !message.startsWith(prefix)) throw new Error("Invalid wallet read message");
  const pkcs8Prefix = [0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20];
  const bytes = new Uint8Array([...pkcs8Prefix, ...secret.slice(0, 32)]);
  const key = await crypto.subtle.importKey("pkcs8", bytes, { name: "Ed25519" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("Ed25519", key, new TextEncoder().encode(message)));
}
export function readChallengeMessage(c: WalletReadChallenge, expected: { wallet: string; audience: string; bodyHash: string }, now = Date.now()): string {
  const expires = c && Date.parse(c.expiresAt);
  if (!c || c.wallet !== expected.wallet || c.audience !== expected.audience || c.bodyHash !== expected.bodyHash || c.cluster !== "devnet" || !/^[A-Za-z0-9_-]{43}$/.test(c.id) || !Number.isFinite(expires) || expires <= now || expires - now > 125_000 || new Date(expires).toISOString() !== c.expiresAt) throw new Error("Wallet challenge does not match this read request");
  return walletReadMessage(c);
}
export async function requestWalletPortfolio(input: { backend: string; wallet: string; market: string; mode: "older" | "recent"; signal: AbortSignal; browser?: boolean; sign: (message: string) => Promise<Uint8Array> }) {
  const configured = new URL(input.backend);
  const origin = configured.origin;
  if (configured.username || configured.password || configured.search || configured.hash || ![origin, `${origin}/`].includes(input.backend) || (configured.protocol !== "https:" && !(configured.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(configured.hostname)))) throw new Error("Wallet reads require an HTTPS backend origin, or HTTP loopback for local development.");
  const body = JSON.stringify({ market: input.market, mode: input.mode });
  if (input.browser) {
    const result = await fetch(`${origin}/wallet/portfolio`, { method: "POST", headers: {
      "content-type": "application/json", "x-wallet-public-key": input.wallet, "x-paritypilot-browser": browserWalletCredential(),
    }, body, signal: input.signal, redirect: "error", cache: "no-store" });
    if (!result.ok) throw new Error(`Portfolio read failed (${result.status}).`);
    return result.json();
  }
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
  const bodyHash = [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
  const cResponse = await fetch(`${origin}/wallet/challenge`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ wallet: input.wallet, bodyHash }), signal: input.signal, redirect: "error", cache: "no-store" });
  if (!cResponse.ok) throw new Error(`Wallet verification is unavailable (${cResponse.status}).`);
  const { challenge } = await cResponse.json() as { challenge: WalletReadChallenge };
  const message = readChallengeMessage(challenge, { wallet: input.wallet, audience: origin, bodyHash });
  const signature = await input.sign(message);
  if (signature.length !== 64) throw new Error("Invalid wallet read signature");
  if (input.signal.aborted) throw new Error("Wallet request cancelled");
  const encoded = btoa(String.fromCharCode(...signature));
  const response = await fetch(`${origin}/wallet/portfolio`, { method: "POST", headers: { "content-type": "application/json", "x-wallet-public-key": input.wallet, "x-wallet-challenge": challenge.id, "x-wallet-signature": encoded }, body, signal: input.signal, redirect: "error", cache: "no-store" });
  if (!response.ok) throw new Error(`Portfolio read failed (${response.status}). Verify again to retry.`);
  return response.json();
}

/** Reconnecting the same public key still requires a fresh read authorization. */
export function currentWalletRead(resultSession: object | null, currentSession: { publicKey: string } | null, resultWallet: string | undefined, resultMarket: string | undefined, selectedMarket: string): boolean {
  return currentSession !== null && resultSession === currentSession && resultWallet === currentSession.publicKey && resultMarket === selectedMarket;
}
