import { proofQuoteGapPpb } from "@paritypilot/domain";
import { randomUUID } from "node:crypto";
import { VersionedTransaction } from "@solana/web3.js";
import { assertDevnetSendAllowed, encodeTransactionSignature, messageDigest, openReadClient, verifyWalletMessageSignature, type NetworkConfig } from "@paritypilot/protocol";
import { CatalogRequestError } from "../catalog/service.js";
import type { HostedPolicy } from "./hosted-policy.js";
import type { BasketTrackingService } from "./tracking.js";

type PreparedLeg = { action: "buy"; data: Awaited<ReturnType<BasketTrackingService["prepareLeg"]>> }
  | { action: "reduce"; data: Awaited<ReturnType<BasketTrackingService["prepareReduction"]>> };

export class LocalManualSend {
  private readonly prepared = new Map<string, PreparedLeg>();

  constructor(private readonly service: BasketTrackingService, private readonly network: NetworkConfig, private readonly maxGapPpb: bigint, private readonly hosted?: HostedPolicy) {
    assertDevnetSendAllowed(network);
    if (maxGapPpb < 0n || maxGapPpb > 10_000_000n) throw new Error("Invalid local devnet quote-gap limit.");
  }

  get usesTransactionProof() { return this.hosted !== undefined; }

  async prepare(wallet: string, basketId: string, version: number, leg: 0 | 1 | 2) {
    const basket = this.hosted ? await this.service.get(wallet, basketId) : null;
    if (basket) await this.hosted!.check("buy", basket.groupAddress);
    const result = await this.service.prepareLeg(wallet, basketId, version, leg);
    if (result.source !== "controlled_demo" || BigInt(result.preview.observedQuoteGapPpb) > this.maxGapPpb) {
      throw new CatalogRequestError("This local trade requires a controlled group and an acceptable simulation gap.", 409);
    }
    for (const [id, entry] of this.prepared) {
      if (entry.data.preview.expiresAtMs <= Date.now()) this.prepared.delete(id);
    }
    if (this.prepared.size >= 32) throw new CatalogRequestError("Too many local preparations. Retry after the current quotes expire.", 429);
    const attemptId = randomUUID();
    if (this.hosted) {
      const decisionVersion = await this.hosted.check("buy", result.preview.groupAddress);
      if (decisionVersion !== result.decisionVersion) throw new CatalogRequestError("Market review changed. Prepare again.", 409);
      await this.hosted.record({ id: attemptId, action: "buy", wallet, basketId, groupAddress: result.preview.groupAddress,
        market: result.preview.marketAddress, leg, decisionVersion, expiresAtMs: result.preview.expiresAtMs,
        messageHash: messageDigest(result.transaction.message.serialize()) });
    }
    this.prepared.set(attemptId, { action: "buy", data: result });
    return {
      preview: result.preview, attemptId, transactionProof: this.usesTransactionProof,
      unsignedTransaction: Buffer.from(result.transaction.serialize()).toString("base64"),
    };
  }

  async prepareReduction(wallet: string, basketId: string, version: number, leg: 0 | 1 | 2) {
    if (!this.hosted) throw new CatalogRequestError("Recovery sending is disabled.", 409);
    const basket = await this.service.get(wallet, basketId);
    const decisionVersion = await this.hosted.check("reduce", basket.groupAddress);
    const result = await this.service.prepareReduction(wallet, basketId, version, leg);
    const { preview } = result;
    const simulated = BigInt(preview.afterCollateralMicro) - BigInt(preview.beforeCollateralMicro);
    if (decisionVersion !== result.decisionVersion || simulated <= 0n ||
        BigInt(proofQuoteGapPpb(preview.quotedOutputMicro, simulated.toString())) > this.maxGapPpb) {
      throw new CatalogRequestError("Recovery terms or simulation changed.", 409);
    }
    for (const [id, entry] of this.prepared) {
      if (entry.data.preview.expiresAtMs <= Date.now()) this.prepared.delete(id);
    }
    if (this.prepared.size >= 32) throw new CatalogRequestError("Too many active preparations.", 429);
    const attemptId = randomUUID();
    await this.hosted.record({ id: attemptId, action: "reduce", wallet, basketId, groupAddress: basket.groupAddress,
      market: preview.marketAddress, leg, decisionVersion, expiresAtMs: preview.expiresAtMs,
      messageHash: messageDigest(result.transaction.message.serialize()) });
    this.prepared.set(attemptId, { action: "reduce", data: result });
    return { attemptId, preview, unsignedTransaction: Buffer.from(result.transaction.serialize()).toString("base64") };
  }

  async submit(expectedWallet: string | null, basketId: string, attemptId: string, signedTransaction: string) {
    const raw = Buffer.from(signedTransaction, "base64");
    let tx: VersionedTransaction;
    try {
      tx = VersionedTransaction.deserialize(raw);
      if (!Buffer.from(tx.serialize()).equals(raw) || tx.signatures.length !== 1) throw new Error();
    } catch {
      throw new CatalogRequestError("Invalid signed transaction.", 400);
    }
    const message = tx.message.serialize();
    const signature = encodeTransactionSignature(tx.signatures[0]!);
    const wallet = tx.message.staticAccountKeys[0]?.toBase58();
    try {
      if (!wallet || tx.message.header.numRequiredSignatures !== 1 ||
          (expectedWallet === null ? !this.hosted : wallet !== expectedWallet)) throw new Error();
      verifyWalletMessageSignature(wallet, message, signature);
    } catch { throw new CatalogRequestError("Invalid signed wallet transaction.", 400); }
    const quoteId = messageDigest(message);
    const recorded = await this.service.recordedSubmission(wallet, basketId, attemptId, signature, quoteId);
    if (recorded) return recorded;

    const prepared = this.prepared.get(attemptId);
    if (!prepared || prepared.data.preview.wallet !== wallet || prepared.data.preview.id !== basketId ||
        !Buffer.from(message).equals(Buffer.from(prepared.data.transaction.message.serialize()))) {
      throw new CatalogRequestError("Preparation is unavailable or the signed message changed.", 409);
    }
    const { preview, decisionVersion, blockhashContextSlot, lastValidBlockHeight } = prepared.data;
    if (this.hosted && await this.hosted.check(prepared.action, preview.groupAddress) !== decisionVersion) {
      throw new CatalogRequestError("Market review changed. Prepare again.", 409);
    }
    const { connection } = openReadClient(this.network, 3_000);
    const [genesisHash, height] = await Promise.all([connection.getGenesisHash(), connection.getBlockHeight("confirmed")]);
    assertDevnetSendAllowed({ ...this.network, genesisHash });
    if (Date.now() >= preview.expiresAtMs || height > lastValidBlockHeight) {
      throw new CatalogRequestError("The quote expired before the attempt was recorded. Prepare again.", 409);
    }

    const commitment = {
      wallet, basketId, id: attemptId, version: preview.version, leg: preview.legIndex,
      signature, message, quoteId, validity: { blockhash: tx.message.recentBlockhash, blockhashContextSlot, lastValidBlockHeight },
      inputMicro: "inputMicro" in preview ? preview.inputMicro : preview.quantityMicro, minimumMicro: preview.minimumOutputMicro,
    };
    if (prepared.action === "reduce") await this.service.recordSignedReduction(commitment);
    else await this.service.recordSignedAttempt(commitment);

    this.prepared.delete(attemptId);
    if (Date.now() >= preview.expiresAtMs || !await this.service.beginBroadcast(attemptId, this.hosted)) {
      return { signature, status: "reconcile_required" as const };
    }
    if (Date.now() >= preview.expiresAtMs) return { signature, status: "reconcile_required" as const };
    try {
      const returned = await connection.sendRawTransaction(raw, {
        maxRetries: 0, skipPreflight: false, preflightCommitment: "confirmed", minContextSlot: Number(preview.simulationSlot),
      });
      if (returned === signature) {
        await this.service.noteSubmitted(attemptId);
        return { signature, status: "submitted" as const };
      }
    } catch {
      // Keep the pre-broadcast record and reservation when RPC cannot establish the outcome.
    }
    return { signature, status: "reconcile_required" as const };
  }
}
