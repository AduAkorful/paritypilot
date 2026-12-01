import { PublicKey } from "@solana/web3.js";
import type { WalletReadAuth } from "../wallet-auth/auth.js";
import type { LocalManualSend } from "./local-send.js";
import { uuid, type BasketTrackingService } from "./tracking.js";

export function basketRoutes(auth: WalletReadAuth, service: BasketTrackingService, localSend?: LocalManualSend) {
  return async (path: string, body: unknown, bytes: Uint8Array, headers: Record<string, string | string[] | undefined>) => {
    const input = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
    if (path === "/wallet/baskets/challenge") {
      try {
        if (typeof input.wallet !== "string" || typeof input.bodyHash !== "string" || !/^[a-f0-9]{64}$/.test(input.bodyHash)) throw new Error();
        const key = new PublicKey(input.wallet);
        if (key.toBase58() !== input.wallet || !PublicKey.isOnCurve(key.toBytes())) throw new Error();
      } catch { return { status: 400, body: { error: "Invalid basket challenge." } }; }
      return { status: 200, body: { challenge: await auth.issue(input.wallet as string, input.bodyHash as string) } };
    }
    if (input.action === "submit_devnet_leg" && localSend?.usesTransactionProof && uuid(input.id) &&
        uuid(input.attemptId) && typeof input.signedTransaction === "string" && input.signedTransaction.length <= 1644 &&
        /^[A-Za-z0-9+/]+={0,2}$/.test(input.signedTransaction)) {
      return { status: 200, body: await localSend.submit(null, input.id, input.attemptId, input.signedTransaction) };
    }
    const header = (name: string) => typeof headers[name] === "string" ? headers[name] as string : "";
    const wallet = await auth.authorize({ wallet: header("x-wallet-public-key"), id: header("x-wallet-challenge"), signature: header("x-wallet-signature"), body: bytes });
    if (!wallet) return { status: 403, body: { error: "Basket tracking ownership verification required." } };
    if (input.action === "list") return { status: 200, body: await service.list(wallet) };
    if (input.action === "create" && typeof input.groupAddress === "string" && typeof input.budgetMicro === "string" && uuid(input.requestId)) {
      return { status: 200, body: await service.create(wallet, { requestId: input.requestId, groupAddress: input.groupAddress, budgetMicro: input.budgetMicro, acknowledgeManualRisk: input.acknowledgeManualRisk === true }) };
    }
    if (["prepare", "submit", "record_attempt"].includes(String(input.action))) return { status: 409, body: { error: "Transaction preparation and sending are disabled pending protocol and wallet validation." } };
    if (!uuid(input.id)) return { status: 400, body: { error: "A basket ID and supported action are required." } };
    if (input.action === "prepare_reduction" && localSend?.usesTransactionProof &&
        typeof input.version === "number" && Number.isSafeInteger(input.version) && input.version >= 0 &&
        (input.leg === 0 || input.leg === 1 || input.leg === 2)) {
      return { status: 200, body: await localSend.prepareReduction(wallet, input.id, input.version, input.leg) };
    }
    if (input.action === "prepare_devnet_leg" || input.action === "submit_devnet_leg") {
      if (!localSend) return { status: 409, body: { error: "Local devnet sending is disabled." } };
      if (input.action === "prepare_devnet_leg" && typeof input.version === "number" && Number.isSafeInteger(input.version) &&
          input.version >= 0 && (input.leg === 0 || input.leg === 1 || input.leg === 2)) {
        return { status: 200, body: await localSend.prepare(wallet, input.id, input.version, input.leg) };
      }
      if (input.action === "submit_devnet_leg" && uuid(input.attemptId) && typeof input.signedTransaction === "string" &&
          input.signedTransaction.length <= 1644 && /^[A-Za-z0-9+/]+={0,2}$/.test(input.signedTransaction)) {
        return { status: 200, body: await localSend.submit(wallet, input.id, input.attemptId, input.signedTransaction) };
      }
      return { status: 400, body: { error: "Invalid local execution request." } };
    }
    if (input.action === "preview_first_leg" && typeof input.version === "number" && Number.isSafeInteger(input.version) && input.version >= 0) {
      return { status: 200, body: await service.previewFirstLeg(wallet, input.id, input.version) };
    }
    if (input.action === "inspect") return { status: 200, body: await service.inspect(wallet, input.id) };
    if (input.action === "reconcile") return { status: 200, body: await service.reconcile(wallet, input.id) };
    if (input.action === "stop" && Number.isSafeInteger(input.version) && Number(input.version) >= 0) return { status: 200, body: await service.stop(wallet, input.id, input.version as number) };
    return { status: 400, body: { error: "Unsupported tracking action." } };
  };
}
