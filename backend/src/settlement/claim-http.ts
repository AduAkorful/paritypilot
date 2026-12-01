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
    if (input.action === "submit" && service.usesTransactionProof && uuid(input.attemptId) &&
        typeof input.signedTransaction === "string" && input.signedTransaction.length <= 1644 &&
        /^[A-Za-z0-9+/]+={0,2}$/.test(input.signedTransaction)) {
      return { status: 200, body: await service.submit(null, input.attemptId, input.signedTransaction) };
    }
    const header = (key: string) => typeof headers[key] === "string" ? headers[key] as string : "";
    const wallet = await auth.authorize({ wallet: header("x-wallet-public-key"), id: header("x-wallet-challenge"), signature: header("x-wallet-signature"), body: bytes });
    if (!wallet) return { status: 403, body: { error: "Claim wallet verification required." } };
    if (input.action === "prepare" && canonical(input.group) && canonical(input.market) &&
        (input.legIndex === 0 || input.legIndex === 1 || input.legIndex === 2)) {
      return { status: 200, body: await service.prepare(wallet, { group: input.group, market: input.market, legIndex: input.legIndex }) };
    }
    if (input.action === "submit" && uuid(input.attemptId) && typeof input.signedTransaction === "string" &&
        input.signedTransaction.length <= 1644 && /^[A-Za-z0-9+/]+={0,2}$/.test(input.signedTransaction)) {
      return { status: 200, body: await service.submit(wallet, input.attemptId, input.signedTransaction) };
    }
    if (input.action === "reconcile" && uuid(input.attemptId)) return { status: 200, body: await service.reconcile(wallet, input.attemptId) };
    if (input.action === "list" && canonical(input.market)) return { status: 200, body: await service.list(wallet, input.market) };
    return { status: 400, body: { error: "Unsupported claim action or invalid request." } };
  };
}
