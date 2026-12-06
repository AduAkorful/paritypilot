import { MAX_OUTCOMES, validLegIndex } from "@paritypilot/domain";
import { browserWallet } from "../wallet-auth/browser.js";
import { isWalletSessionRead } from "@paritypilot/domain/wallet-read";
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
    const browser = browserWallet(headers);
    if (input.action === "submit_devnet_leg" && localSend && (localSend.usesTransactionProof || browser) && uuid(input.id) &&
        uuid(input.attemptId) && typeof input.signedTransaction === "string" && input.signedTransaction.length <= 1644 &&
        /^[A-Za-z0-9+/]+={0,2}$/.test(input.signedTransaction)) {
      if (browser && !await service.browserOwns(browser.wallet, input.id, browser.scope)) return { status: 404, body: { error: "Basket not found in this browser." } };
      return { status: 200, body: await localSend.submit(browser?.wallet ?? null, input.id, input.attemptId, input.signedTransaction) };
    }
    if (input.action === "submit_atomic_basket" && localSend?.usesTransactionProof && uuid(input.id) &&
        uuid(input.attemptId) && typeof input.signedTransaction === "string" && input.signedTransaction.length <= 1644 &&
        /^[A-Za-z0-9+/]+={0,2}$/.test(input.signedTransaction)) {
      if (browser && !await service.browserOwns(browser.wallet, input.id, browser.scope)) return { status: 404, body: { error: "Basket not found in this browser." } };
      return { status: 200, body: await localSend.submitAtomic(browser?.wallet ?? null, input.id, input.attemptId, input.signedTransaction) };
    }
    const header = (name: string) => typeof headers[name] === "string" ? headers[name] as string : "";
    const browserAction = [
      "list", "create", "inspect", "reconcile", "stop", "estimate_basket_exit", "preview_first_leg",
      "prepare_reduction", "prepare_atomic_basket", "prepare_atomic_exit",
      "prepare_devnet_leg", "prepare_devnet_batch",
    ].includes(String(input.action));
    if (browser && browserAction && input.action !== "list" && input.action !== "create" &&
        (!uuid(input.id) || !await service.browserOwns(browser.wallet, input.id, browser.scope))) {
      return { status: 404, body: { error: "Basket not found in this browser." } };
    }
    const wallet = browser && browserAction ? browser.wallet : await auth.authorize({ wallet: header("x-wallet-public-key"), id: header("x-wallet-challenge"), signature: header("x-wallet-signature"), body: bytes, readToken: isWalletSessionRead(path, input.action) ? header("x-wallet-read-session") : undefined });
    if (!wallet) return { status: 403, body: { error: "Basket tracking ownership verification required." } };
    if (input.action === "list") return { status: 200, body: await service.list(wallet, browser?.scope) };
    if (input.action === "create" && typeof input.groupAddress === "string" && typeof input.budgetMicro === "string" && uuid(input.requestId)) {
      if (input.strategy !== undefined && input.strategy !== "yes" && input.strategy !== "no") return { status: 400, body: { error: "Unsupported basket side." } };
      if (input.strategy === "yes" && (typeof input.yesRiskReviewVersion !== "number" || !Number.isSafeInteger(input.yesRiskReviewVersion))) return { status: 400, body: { error: "Acknowledge the current YES cancellation risk." } };
      if (input.targetLeg !== undefined && !validLegIndex(input.targetLeg, MAX_OUTCOMES)) return { status: 400, body: { error: "Unsupported outcome." } };
      if (input.minWinPayoutMicro !== undefined && typeof input.minWinPayoutMicro !== "string") return { status: 400, body: { error: "Unsupported outcome payout." } };
      if (/^\d{1,12}$/.test(input.budgetMicro)) await localSend?.checkEntry(wallet, input.groupAddress, BigInt(input.budgetMicro));
      return { status: 200, body: await service.create(wallet, { requestId: input.requestId, groupAddress: input.groupAddress, budgetMicro: input.budgetMicro, strategy: input.strategy, targetLeg: input.targetLeg, minWinPayoutMicro: input.minWinPayoutMicro, yesRiskReviewVersion: input.strategy === "yes" ? Number(input.yesRiskReviewVersion) : undefined, acknowledgeManualRisk: input.acknowledgeManualRisk === true }, browser?.scope) };
    }
    if (["prepare", "submit", "record_attempt"].includes(String(input.action))) return { status: 409, body: { error: "Transaction preparation and sending are disabled pending protocol and wallet validation." } };
    if (!uuid(input.id)) return { status: 400, body: { error: "A basket ID and supported action are required." } };
    if (input.action === "estimate_basket_exit" && typeof input.version === "number" && Number.isSafeInteger(input.version) && input.version >= 0) {
      return { status: 200, body: await service.estimateExit(wallet, input.id, input.version) };
    }
    if (input.action === "prepare_reduction" && localSend?.usesTransactionProof &&
        typeof input.version === "number" && Number.isSafeInteger(input.version) && input.version >= 0 &&
        validLegIndex(input.leg, MAX_OUTCOMES)) {
      return { status: 200, body: await localSend.prepareReduction(wallet, input.id, input.version, input.leg, input.route === "redeem" ? "redeem" : "sale") };
    }
    if((input.action==="prepare_atomic_basket"||input.action==="prepare_atomic_exit")&&localSend?.usesTransactionProof&&typeof input.version==="number"&&Number.isSafeInteger(input.version)&&input.version>=0)return {status:200,body:await localSend.prepareAtomic(wallet,input.id,input.version,input.action==="prepare_atomic_exit")};
    if (input.action === "prepare_devnet_leg" || input.action === "submit_devnet_leg" || input.action === "prepare_devnet_batch") {
      if (!localSend) return { status: 409, body: { error: "Local devnet sending is disabled." } };
      if (input.action === "prepare_devnet_batch" && typeof input.version === "number" && Number.isSafeInteger(input.version) &&
          input.version >= 0 && validLegIndex(input.leg, MAX_OUTCOMES) && typeof input.count === "number") {
        const { legs } = await localSend.prepareBatch(wallet, input.id, input.version, input.leg, input.count, input.acceptLockedLoss === true);
        return { status: 200, body: { legs: legs.map(leg => ({ ...leg, transactionProof: !!browser || leg.transactionProof })) } };
      }
      if (input.action === "prepare_devnet_leg" && typeof input.version === "number" && Number.isSafeInteger(input.version) &&
          input.version >= 0 && validLegIndex(input.leg, MAX_OUTCOMES)) {
        const prepared = await localSend.prepare(wallet, input.id, input.version, input.leg, input.acceptLockedLoss === true);
        return { status: 200, body: { ...prepared, transactionProof: !!browser || prepared.transactionProof } };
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
