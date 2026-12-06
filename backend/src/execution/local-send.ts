import { proofQuoteGapPpb } from "@paritypilot/domain";
import { randomUUID } from "node:crypto";
import { VersionedTransaction } from "@solana/web3.js";
import { assertDevnetSendAllowed, BATCH_MAX_BUYS, encodeTransactionSignature, messageDigest, openReadClient, verifyAtomicBuyCommitment, verifyWalletMessageSignature, type NetworkConfig } from "@paritypilot/protocol";
import { CatalogRequestError } from "../catalog/service.js";
import type { HostedPolicy } from "./hosted-policy.js";
import type { BasketTrackingService } from "./tracking.js";

/** `later` marks a buy signed in a batch that is sent after the first: by when, and which batch it belongs to. */
type PreparedLeg = { action: "buy"; data: Awaited<ReturnType<BasketTrackingService["prepareLeg"]>>; later?: { batchId: string; sendByMs: number } }
  | { action: "reduce"; data: Awaited<ReturnType<BasketTrackingService["prepareReduction"]>> };

/** A wallet holds at most this many prepared transactions at once, which is one full batch. */
const WALLET_PREPARED_LIMIT = 4;
const deadline = (entry: PreparedLeg) => entry.action === "buy" && entry.later ? entry.later.sendByMs : entry.data.preview.expiresAtMs;

export class LocalManualSend {
  private readonly prepared = new Map<string, PreparedLeg>();

  constructor(private readonly service: BasketTrackingService, private readonly network: NetworkConfig, private readonly maxGapPpb: bigint, private readonly hosted?: HostedPolicy) {
    assertDevnetSendAllowed(network);
    if (maxGapPpb < 0n || maxGapPpb > 10_000_000n) throw new Error("Invalid local devnet quote-gap limit.");
  }

  get usesTransactionProof() { return this.hosted !== undefined; }

  /** Per-market size limits, checked before a basket is recorded so an oversized one is refused up front. */
  async checkEntry(wallet: string, group: string, budgetMicro: bigint) { await this.hosted?.checkEntry(wallet, group, budgetMicro); }

  async prepareAtomic(wallet:string,basketId:string,version:number,selling = false){
    if(!this.hosted)throw new CatalogRequestError("Atomic execution requires the hosted Devnet profile.",409);
    const basket=await this.service.get(wallet,basketId);const decisionVersion=await this.hosted.checkAtomic(basket.groupAddress, selling);
    const prepared = selling ? await this.service.prepareExit(wallet, basketId, version) : await this.service.prepareAtomic(wallet, basketId, version);
    if(prepared.decisionVersion!==decisionVersion)throw new CatalogRequestError("Market review changed. Prepare again.",409);
    if(!selling)await this.hosted.checkEntry(wallet,basket.groupAddress,BigInt(basket.budgetMicro),basketId);
    const id = randomUUID();
    const { preview, blockhashContextSlot, lastValidBlockHeight } = prepared;
    await this.service.saveAtomicPreparation({
      id, wallet, basketId, groupAddress: basket.groupAddress, market: preview.legs[0]!.market, decisionVersion, selling,
      expiresAt: new Date(preview.approveByMs), messageHash: messageDigest(prepared.transaction.serializeMessage()),
      details: JSON.stringify({ preview, version, blockhashContextSlot, lastValidBlockHeight }),
    });
    return { attemptId: id, preview, selling, unsignedTransaction: Buffer.from(prepared.unsignedTransaction).toString("base64"), executionEnabled: false };
  }

  async submitAtomic(expectedWallet: string | null, basketId: string, attemptId: string, signedTransaction: string) {
    if (!this.hosted) throw new CatalogRequestError("Atomic execution requires the hosted Devnet profile.", 409);
    const raw = Buffer.from(signedTransaction, "base64");
    let tx: VersionedTransaction;
    try {
      tx = VersionedTransaction.deserialize(raw);
      if (!Buffer.from(tx.serialize()).equals(raw) || tx.signatures.length !== 1 || tx.message.header.numRequiredSignatures !== 1) throw new Error();
    } catch {
      throw new CatalogRequestError("Invalid signed atomic transaction.", 400);
    }
    const message = tx.message.serialize();
    const wallet = tx.message.staticAccountKeys[0]?.toBase58();
    const signature = encodeTransactionSignature(tx.signatures[0]!);
    if (!wallet || (expectedWallet !== null && wallet !== expectedWallet)) throw new CatalogRequestError("Atomic wallet changed.", 403);
    verifyWalletMessageSignature(wallet, message, signature);
    const messageHash = messageDigest(message);
    const recorded = await this.service.recordedAtomicSubmission(wallet, basketId, attemptId, signature, messageHash);
    if (recorded) return recorded;
    const stored = await this.service.atomicPreparation(attemptId, wallet, basketId, messageHash);
    if (!stored?.details) throw new CatalogRequestError("Atomic preparation expired or does not match the signed message.", 409);
    const selling = stored.action === "atomic_exit";
    const { preview, version, blockhashContextSlot, lastValidBlockHeight } = JSON.parse(stored.details) as Pick<
      Awaited<ReturnType<BasketTrackingService["prepareAtomic"]>>, "preview" | "version" | "blockhashContextSlot" | "lastValidBlockHeight">;
    const { client, connection } = openReadClient(this.network, 3_000);
    const verified = verifyAtomicBuyCommitment({ client, network: this.network, wallet, markets: preview.legs.map(leg => leg.market) as [string, string, string],
      strategy: preview.strategy, selling, message, signature, effects: preview.legs.map(leg => ({ inputMicro: leg.inputMicro, minimumMicro: leg.minimumOutputMicro })) as
        Parameters<typeof verifyAtomicBuyCommitment>[0]["effects"] });
    const [genesisHash, height] = await Promise.all([connection.getGenesisHash(), connection.getBlockHeight("confirmed")]);
    assertDevnetSendAllowed({ ...this.network, genesisHash });
    if (height > lastValidBlockHeight || Date.now() >= stored.expiresAt.getTime() || await this.hosted.checkAtomic(stored.groupAddress, selling) !== stored.decisionVersion) {
      throw new CatalogRequestError("Atomic quote or market approval expired. Prepare again.", 409);
    }
    let validUntil = preview.expiresAtMs;
    let minimumSlot = preview.slot;
    if (Date.now() >= validUntil) {
      const approval = { transaction: tx, legs: preview.legs, networkFeeLamports: preview.networkFeeLamports, accountRentLamports: preview.accountRentLamports };
      const refreshed = selling
        ? await this.service.prepareExit(wallet, basketId, version, approval)
        : await this.service.prepareAtomic(wallet, basketId, version, approval);
      if (refreshed.decisionVersion !== stored.decisionVersion) throw new CatalogRequestError("Market review changed. Prepare again.", 409);
      validUntil = Math.min(refreshed.preview.expiresAtMs, stored.expiresAt.getTime());
      minimumSlot = refreshed.preview.slot;
    }
    if (Date.now() >= validUntil) throw new CatalogRequestError("Atomic approval expired. Prepare again.", 409);
    try {
      const attempt = await this.service.recordAtomicAttempt({ wallet, basketId, id: attemptId, version, decisionVersion: stored.decisionVersion, signature,
        messageHash, quoteId: messageHash, hosted: this.hosted, selling, dispatchByMs: validUntil,
        effects: verified.effects.map(effect => ({ leg: effect.leg, inputMicro: effect.inputMicro, minimumMicro: effect.minimumMicro })) as
          Parameters<BasketTrackingService["recordAtomicAttempt"]>[0]["effects"],
        validity: { blockhash: tx.message.recentBlockhash, blockhashContextSlot, lastValidBlockHeight, expiresAt: stored.expiresAt } });
      if (attempt.state !== "broadcasting") return { signature, status: "reconcile_required" as const };
    } catch (error) {
      const concurrent = await this.service.recordedAtomicSubmission(wallet, basketId, attemptId, signature, messageHash);
      if (concurrent) return concurrent;
      throw error;
    }
    try {
      if (Date.now() < validUntil && await connection.sendRawTransaction(raw, { maxRetries: 0, skipPreflight: false, preflightCommitment: "confirmed", minContextSlot: minimumSlot }) === signature) {
        await this.service.noteAtomicSubmitted(attemptId);
        return { signature, status: "submitted" as const };
      }
    } catch { /* The persisted attempt remains available for reconciliation. */ }
    return { signature, status: "reconcile_required" as const };
  }

  private dropBatch(batchId: string) {
    for (const [id, entry] of this.prepared) if (entry.action === "buy" && entry.later?.batchId === batchId) this.prepared.delete(id);
  }

  /**
   * Preparations live until their quote expires. Buys and recovery sales have separate pools so
   * entry traffic can never crowd out a holder's exit, and each wallet holds only a few at once.
   */
  private reserveSlot(wallet: string, action: "buy" | "reduce", slots = 1) {
    const now = Date.now();
    let forAction = 0, forWallet = 0;
    for (const [id, entry] of this.prepared) {
      if (deadline(entry) <= now) { this.prepared.delete(id); continue; }
      if (entry.action === action) forAction++;
      if (entry.data.preview.wallet === wallet) forWallet++;
    }
    if (forWallet + slots > WALLET_PREPARED_LIMIT) throw new CatalogRequestError("This wallet already has transactions waiting for approval. Approve or let them expire first.", 429);
    if (forAction + slots > 32) throw new CatalogRequestError("Too many transactions are being prepared. Retry after the current quotes expire.", 429);
  }

  async prepare(wallet: string, basketId: string, version: number, leg: number, acceptLockedLoss = false) {
    return (await this.prepareBuys(wallet, basketId, version, leg, 1, acceptLockedLoss))[0]!;
  }

  /**
   * Prepares the next `count` buys of a basket for one wallet prompt. They are kept until they are sent or
   * expire; the buys after the first are checked again when their turn comes (see `submit`).
   */
  async prepareBatch(wallet: string, basketId: string, version: number, leg: number, count: number, acceptLockedLoss = false) {
    if (!Number.isSafeInteger(count) || count < 2 || count > BATCH_MAX_BUYS) throw new CatalogRequestError("One approval covers two to four buys.", 400);
    return { legs: await this.prepareBuys(wallet, basketId, version, leg, count, acceptLockedLoss) };
  }

  private async prepareBuys(wallet: string, basketId: string, version: number, leg: number, count: number, acceptLockedLoss: boolean) {
    const basket = this.hosted ? await this.service.get(wallet, basketId) : null;
    if (basket) {
      await this.hosted!.check("buy", basket.groupAddress);
      await this.hosted!.checkEntry(wallet, basket.groupAddress, BigInt(basket.budgetMicro), basketId);
    }
    const results = await this.service.prepareLegs(wallet, basketId, version, leg, count, acceptLockedLoss);
    // Without the hosted policy there are no per-market limits, so local sending stays on controlled markets.
    if (results.some(result => (!this.hosted && result.source !== "controlled_demo") || BigInt(result.preview.observedQuoteGapPpb) > this.maxGapPpb)) {
      throw new CatalogRequestError("This trade needs a market that allows buying and an acceptable simulation gap.", 409);
    }
    // Preparing again replaces what this wallet had waiting for the same basket, so an abandoned approval does not block the next one.
    for (const [id, entry] of this.prepared) {
      if (entry.action === "buy" && entry.data.preview.wallet === wallet && entry.data.preview.id === basketId) this.prepared.delete(id);
    }
    this.reserveSlot(wallet, "buy", results.length);
    const decisionVersion = this.hosted ? await this.hosted.check("buy", results[0]!.preview.groupAddress) : null;
    if (decisionVersion !== null && results.some(result => result.decisionVersion !== decisionVersion)) throw new CatalogRequestError("Market review changed. Prepare again.", 409);
    const batchId = randomUUID();
    const prepared = [];
    for (const result of results) {
      const attemptId = randomUUID();
      const batch = result.preview.batch;
      const later = batch && batch.index > 0 ? { batchId, sendByMs: batch.sendByMs } : undefined;
      if (this.hosted && decisionVersion !== null) {
        await this.hosted.record({ id: attemptId, action: "buy", wallet, basketId, groupAddress: result.preview.groupAddress,
          market: result.preview.marketAddress, leg: result.preview.legIndex, decisionVersion, expiresAtMs: later?.sendByMs ?? result.preview.expiresAtMs,
          messageHash: messageDigest(result.transaction.message.serialize()) });
      }
      this.prepared.set(attemptId, { action: "buy", data: result, later });
      prepared.push({
        preview: result.preview, attemptId, transactionProof: this.usesTransactionProof,
        unsignedTransaction: Buffer.from(result.transaction.serialize()).toString("base64"),
      });
    }
    return prepared;
  }

  async prepareReduction(wallet: string, basketId: string, version: number, leg: number, route: "sale" | "redeem" = "sale") {
    if (!this.hosted) throw new CatalogRequestError("Recovery sending is disabled.", 409);
    const basket = await this.service.get(wallet, basketId);
    const decisionVersion = await this.hosted.check("reduce", basket.groupAddress);
    const result = await this.service.prepareReduction(wallet, basketId, version, leg, route);
    const { preview } = result;
    const simulated = BigInt(preview.afterCollateralMicro) - BigInt(preview.beforeCollateralMicro);
    if (decisionVersion !== result.decisionVersion || simulated <= 0n ||
        BigInt(proofQuoteGapPpb(preview.quotedOutputMicro, simulated.toString())) > this.maxGapPpb) {
      throw new CatalogRequestError("Recovery terms or simulation changed.", 409);
    }
    this.reserveSlot(wallet, "reduce");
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
    const later = prepared.action === "buy" ? prepared.later : undefined;
    const sendBy = later?.sendByMs ?? preview.expiresAtMs;
    if (Date.now() >= sendBy || height > lastValidBlockHeight) {
      if (later) this.dropBatch(later.batchId);
      throw new CatalogRequestError(later ? "This approval expired before the buy could be sent. Approve the remaining buys again." : "The quote expired before the attempt was recorded. Prepare again.", 409);
    }
    // A buy signed in a batch was prepared before the buys ahead of it were sent, so it is checked again now.
    let version = preview.version, minimumSlot = Number(preview.simulationSlot);
    if (later) {
      try {
        const checked = await this.service.recheckSignedLeg(wallet, basketId, preview.legIndex, tx);
        if (checked.decisionVersion !== decisionVersion) throw new CatalogRequestError("Market review changed. Prepare again.", 409);
        version = checked.version;
        minimumSlot = checked.slot;
      } catch (error) {
        // A buy that fails its check is dropped with the ones signed after it; the holder is asked again.
        this.dropBatch(later.batchId);
        throw error;
      }
    }

    const commitment = {
      wallet, basketId, id: attemptId, version, leg: preview.legIndex,
      signature, message, quoteId, validity: { blockhash: tx.message.recentBlockhash, blockhashContextSlot, lastValidBlockHeight },
      inputMicro: "inputMicro" in preview ? preview.inputMicro : preview.quantityMicro, minimumMicro: preview.minimumOutputMicro,
      route: "route" in preview ? preview.route : "sale" as const,
    };
    if (prepared.action === "reduce") await this.service.recordSignedReduction(commitment);
    else await this.service.recordSignedAttempt(commitment);

    this.prepared.delete(attemptId);
    if (Date.now() >= sendBy || !await this.service.beginBroadcast(attemptId, this.hosted)) {
      return { signature, status: "reconcile_required" as const };
    }
    if (Date.now() >= sendBy) return { signature, status: "reconcile_required" as const };
    try {
      const returned = await connection.sendRawTransaction(raw, {
        maxRetries: 0, skipPreflight: false, preflightCommitment: "confirmed", minContextSlot: minimumSlot,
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
