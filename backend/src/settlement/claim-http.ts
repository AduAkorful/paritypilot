import { MAX_OUTCOMES, validLegIndex } from "@paritypilot/domain";
import { browserWallet } from "../wallet-auth/browser.js";
import { PublicKey } from "@solana/web3.js";
import { uuid } from "../execution/tracking.js";
import type { WalletReadAuth } from "../wallet-auth/auth.js";
import type { LocalClaims } from "./claims.js";

function canonical(value: unknown): value is string {
  try { return typeof value === "string" && new PublicKey(value).toBase58() === value; }
  catch { return false; }
}

export function claimRoutes(auth: WalletReadAuth, service: LocalClaims) {
  return async (path: string, body: unknown, bytes: Uint8Array, headers: Record<string, string | string[] | undefined>) => {
    const input = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
    if (path === "/wallet/claims/challenge") {
      if (!canonical(input.wallet) || !PublicKey.isOnCurve(new PublicKey(input.wallet).toBytes()) ||
          typeof input.bodyHash !== "string" || !/^[a-f0-9]{64}$/.test(input.bodyHash)) return { status: 400, body: { error: "Invalid claim challenge." } };
      return { status: 200, body: { challenge: await auth.issue(input.wallet, input.bodyHash) } };
    }
    const browser = browserWallet(headers);
    if (input.action === "submit" && (service.usesTransactionProof || browser) && uuid(input.attemptId) &&
        typeof input.signedTransaction === "string" && input.signedTransaction.length <= 1644 &&
        /^[A-Za-z0-9+/]+={0,2}$/.test(input.signedTransaction)) {
      return { status: 200, body: await service.submit(browser?.wallet ?? null, input.attemptId, input.signedTransaction, browser?.scope) };
    }
    const header = (key: string) => typeof headers[key] === "string" ? headers[key] as string : "";
    const wallet = browser && ["list", "reconcile", "prepare"].includes(String(input.action))
      ? browser.wallet : await auth.authorize({ wallet: header("x-wallet-public-key"), id: header("x-wallet-challenge"), signature: header("x-wallet-signature"), body: bytes });
    if (!wallet) return { status: 403, body: { error: "Claim wallet verification required." } };
    if (input.action === "prepare" && canonical(input.group) && canonical(input.market) &&
        validLegIndex(input.legIndex, MAX_OUTCOMES)) {
      return { status: 200, body: await service.prepare(wallet, { group: input.group, market: input.market, legIndex: input.legIndex }, browser?.scope) };
    }
    if (input.action === "submit" && uuid(input.attemptId) && typeof input.signedTransaction === "string" &&
        input.signedTransaction.length <= 1644 && /^[A-Za-z0-9+/]+={0,2}$/.test(input.signedTransaction)) {
      return { status: 200, body: await service.submit(wallet, input.attemptId, input.signedTransaction) };
    }
    if (input.action === "reconcile" && uuid(input.attemptId)) return { status: 200, body: await service.reconcile(wallet, input.attemptId, browser?.scope) };
    if (input.action === "list" && canonical(input.market)) return { status: 200, body: await service.list(wallet, input.market, browser?.scope) };
    return { status: 400, body: { error: "Unsupported claim action or invalid request." } };
  };
}
