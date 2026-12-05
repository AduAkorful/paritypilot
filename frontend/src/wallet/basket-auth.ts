import { walletBasketMessage, type WalletBasketChallenge } from "@paritypilot/domain/wallet-basket";
import { backendOrigin } from "../backend-origin";
import { readChallengeMessage } from "./read-auth";
import { isWalletSessionRead } from "@paritypilot/domain/wallet-read";
import { browserWalletCredential } from "./browser-scope";
import { clearReadSession, readSession } from "./read-session";

export function basketChallengeMessage(c: WalletBasketChallenge, expected: { wallet: string; audience: string; bodyHash: string }, now = Date.now()) {
  readChallengeMessage(c, expected, now); // Same identity/expiry checks; different message purpose and path.
  return walletBasketMessage(c);
}
export class WalletRequestError extends Error {
  constructor(readonly status: number, message: string, readonly detail?: Record<string, string>) { super(message); }
}

function detailOf(data: unknown): Record<string, string> | undefined {
  const detail = (data as { detail?: unknown } | null)?.detail;
  if (!detail || typeof detail !== "object" || Array.isArray(detail)) return undefined;
  return Object.fromEntries(Object.entries(detail).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
}

type WalletRequest = {
  backend: string; wallet: string; body: Record<string, unknown>; signal: AbortSignal; browser?: boolean;
  sign: (message: string) => Promise<Uint8Array>; isCurrent?: () => boolean;
};

export async function requestBasketTracking(input: WalletRequest) {
  return requestWalletPurpose(input, { challengePath: "/wallet/baskets/challenge", path: "/wallet/baskets", message: basketChallengeMessage });
}

/** Shared transport; each public wrapper fixes its path and purpose-specific message. */
export async function requestWalletPurpose(input: WalletRequest, authorization: { challengePath: string; path: string; message: typeof basketChallengeMessage }) {
  function assertCurrent() {
    if (input.signal.aborted || input.isCurrent?.() === false) throw new Error("Wallet request cancelled or session changed.");
  }
  assertCurrent();
  const origin = backendOrigin(input.backend);
  const body = JSON.stringify(input.body);
  if (input.browser) {
    const result = await fetch(`${origin}${authorization.path}`, {
      method: "POST", headers: { "content-type": "application/json", "x-wallet-public-key": input.wallet, "x-paritypilot-browser": browserWalletCredential() },
      body, signal: input.signal, redirect: "error", cache: "no-store",
    });
    const data = await result.json().catch(() => null);
    assertCurrent();
    if (!result.ok) throw new WalletRequestError(result.status, data?.error ?? `Wallet request failed (${result.status}).`, detailOf(data));
    return data;
  }
  const read = isWalletSessionRead(authorization.path, input.body.action) ? readSession(origin, input.wallet) : null;
  if (read) {
    const result = await fetch(`${origin}${authorization.path}`, {
      method: "POST", headers: { "content-type": "application/json", "x-wallet-public-key": input.wallet, "x-wallet-read-session": read.token },
      body, signal: input.signal, redirect: "error", cache: "no-store",
    });
    const data = await result.json().catch(() => null);
    assertCurrent();
    if (result.status === 403) clearReadSession(origin, input.wallet, read.token);
    if (!result.ok) throw new WalletRequestError(result.status, data?.error ?? `Wallet request failed (${result.status}).`, detailOf(data));
    return data;
  }
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
  const bodyHash = [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
  assertCurrent();
  const response = await fetch(`${origin}${authorization.challengePath}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ wallet: input.wallet, bodyHash }), signal: input.signal, redirect: "error", cache: "no-store" });
  if (!response.ok) throw new WalletRequestError(response.status, `Wallet verification unavailable (${response.status}).`);
  const { challenge } = await response.json() as { challenge: WalletBasketChallenge };
  assertCurrent();
  const signature = await input.sign(authorization.message(challenge, { wallet: input.wallet, audience: origin, bodyHash }));
  assertCurrent();
  if (signature.length !== 64) throw new Error("Wallet request cancelled or wallet signature invalid.");
  const result = await fetch(`${origin}${authorization.path}`, { method: "POST", headers: { "content-type": "application/json", "x-wallet-public-key": input.wallet, "x-wallet-challenge": challenge.id, "x-wallet-signature": btoa(String.fromCharCode(...signature)) }, body, signal: input.signal, redirect: "error", cache: "no-store" });
  if (!result.ok) {
    const error = await result.json().catch(() => ({})) as { error?: string };
    throw new WalletRequestError(result.status, error?.error ?? `Wallet request failed (${result.status}).`, detailOf(error));
  }
  // A submit may have reached the server even if the wallet changes during the request.
  const data = await result.json();
  assertCurrent();
  return data;
}

export async function submitWalletTransaction(input: Omit<WalletRequest, "sign">, path: "/wallet/baskets" | "/wallet/claims") {
  if (input.signal.aborted || input.isCurrent?.() === false) throw new Error("Wallet session changed before submission.");
  const response = await fetch(`${backendOrigin(input.backend)}${path}`, {
    method: "POST", headers: { "content-type": "application/json",
      ...(input.browser ? { "x-wallet-public-key": input.wallet, "x-paritypilot-browser": browserWalletCredential() } : {}),
    }, body: JSON.stringify(input.body),
    cache: "no-store", redirect: "error", signal: input.signal,
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) throw new WalletRequestError(response.status, result?.error ?? "Submission status is unavailable.");
  if (input.signal.aborted || input.isCurrent?.() === false) throw new Error("Wallet session changed during submission. Check the recorded attempt.");
  return result;
}

/** A basket observation is a temporary snapshot, not a current balance indefinitely. */
export function basketObservationFresh(observedAtUnix: number | undefined, nowUnix: number): boolean {
  return Number.isSafeInteger(observedAtUnix) && Number.isSafeInteger(nowUnix) && observedAtUnix! <= nowUnix && nowUnix - observedAtUnix! <= 15;
}

/** Acquisition remains incomplete even when a later leg is pending. */
export function hasIncompleteAcquisitions(legs: readonly { status: string }[]): boolean {
  return legs.some(leg => leg.status === "reconciled") && !legs.every(leg => leg.status === "reconciled" || leg.status === "skipped");
}
