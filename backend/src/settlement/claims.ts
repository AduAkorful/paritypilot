import { MAX_OUTCOMES, validLegIndex } from "@paritypilot/domain";
import { randomUUID } from "node:crypto";
import type { PrismaClient, TrackedClaimAttempt } from "@prisma/client";
import { PublicKey, VersionedTransaction } from "@solana/web3.js";
import type { WalletReceipt } from "@paritypilot/domain";
import {
  assertDevnetSendAllowed, ClaimBlocked, encodeTransactionSignature, messageDigest, openReadClient, prepareClaim,
  readClaimTerms, readCommittedManualReceipt, readFinalizedAbsence, verifyWalletMessageSignature, type NetworkConfig,
} from "@paritypilot/protocol";
import { CatalogRequestError } from "../catalog/service.js";
import { publishNotification } from "../notifications/service.js";
import type { HostedPolicy } from "../execution/hosted-policy.js";
import { OPEN_ATTEMPT_STATES, RELEASED_ATTEMPT_STATES } from "../execution/send-state.js";
import { PortfolioLedger } from "../portfolio/service.js";
import { createSkippingDuplicates } from "../db.js";

type Target = { group: string; market: string; legIndex: number };
type Prepared = Awaited<ReturnType<typeof prepareClaim>>;
type ClaimTerms = NonNullable<WalletReceipt["claim"]>;
const blocked = (message: string, status = 409): never => { throw new CatalogRequestError(message, status); };
const detail = ({ id, wallet, group, market, legIndex, signature, state, finalizedSlot, collateralMicro, feeLamports }: TrackedClaimAttempt) =>
  ({ id, wallet, group, market, legIndex, signature, state, finalizedSlot, collateralMicro, feeLamports });

function termsFrom({ yesMint, noMint, winningSide, yesBurnMicro, noBurnMicro, collateralMicro }: ClaimTerms): ClaimTerms {
  return { yesMint, noMint, winningSide, yesBurnMicro, noBurnMicro, collateralMicro };
}

export class LocalClaims {
  private readonly preparations = new Map<string, Prepared & { browserScope?: string }>();

  constructor(private readonly db: PrismaClient, private readonly network: NetworkConfig, private readonly sendingEnabled = true, private readonly hosted?: HostedPolicy) { assertDevnetSendAllowed(network); }

  get usesTransactionProof() { return this.hosted !== undefined; }

  private context(wallet: string, target: Target) {
    const { client, connection } = openReadClient(this.network, 3_000);
    return {
      client, connection, network: this.network, wallet: new PublicKey(wallet), group: new PublicKey(target.group),
      market: new PublicKey(target.market), legIndex: target.legIndex,
    };
  }

  private async assertUnreserved(wallet: string, market: string) {
    const [trade, claim] = await Promise.all([
      this.db.manualExecutionReservation.findUnique({ where: { wallet_market: { wallet, market } } }),
      this.db.trackedClaimAttempt.findFirst({ where: { wallet, market, state: { in: OPEN_ATTEMPT_STATES } } }),
    ]);
    if (trade || claim) blocked("Reconcile the outstanding wallet market transaction first.");
  }

  async prepare(wallet: string, target: Target, browserScope?: string) {
    if (!this.sendingEnabled) return blocked("Claim sending is disabled.");
    const decisionVersion = await this.hosted?.check("claim", target.group);
    await this.assertUnreserved(wallet, target.market);
    const prepared = await prepareClaim(this.context(wallet, target)).catch(error => {
      if (error instanceof ClaimBlocked) return blocked(error.message);
      return blocked("Devnet claim evidence is unavailable.", 503);
    });
    for (const [id, value] of this.preparations) {
      if (value.preview.expiresAtMs <= Date.now()) this.preparations.delete(id);
    }
    await this.assertUnreserved(wallet, target.market);
    if (this.preparations.size >= 32) return blocked("Too many active claim previews.", 429);
    if (Date.now() >= prepared.preview.expiresAtMs) return blocked("Claim preparation expired.");
    const attemptId = randomUUID();
    if (this.hosted && decisionVersion !== undefined) {
      if (await this.hosted.check("claim", target.group) !== decisionVersion) return blocked("Market review changed. Prepare again.");
      await this.hosted.record({ id: attemptId, action: "claim", wallet, groupAddress: target.group,
        market: target.market, leg: target.legIndex, decisionVersion, expiresAtMs: prepared.preview.expiresAtMs,
        messageHash: messageDigest(prepared.transaction.message.serialize()) });
    }
    this.preparations.set(attemptId, { ...prepared, browserScope });
    return { attemptId, transactionProof: !!browserScope || this.usesTransactionProof, preview: prepared.preview, unsignedTransaction: Buffer.from(prepared.transaction.serialize()).toString("base64") };
  }

  async submit(expectedWallet: string | null, attemptId: string, signedTransaction: string, browserScope?: string) {
    const prepared = this.preparations.get(attemptId);
    const raw = Buffer.from(signedTransaction, "base64");
    let tx: VersionedTransaction;
    let wallet: string;
    let signature: string;
    let message: Uint8Array;
    try {
      tx = VersionedTransaction.deserialize(raw);
      message = tx.message.serialize();
      if (tx.signatures.length !== 1 || !Buffer.from(tx.serialize()).equals(raw)) throw new Error();
      wallet = tx.message.staticAccountKeys[0]?.toBase58() ?? "";
      if (!wallet || tx.message.header.numRequiredSignatures !== 1 ||
          (expectedWallet === null ? !this.hosted : wallet !== expectedWallet)) throw new Error();
      signature = encodeTransactionSignature(tx.signatures[0]!);
      verifyWalletMessageSignature(wallet, message, signature);
    } catch { return blocked("The wallet signature or claim message is invalid.", 400); }
    const existing = await this.db.trackedClaimAttempt.findFirst({ where: { id: attemptId, wallet } });
    if (existing) {
      if (browserScope && existing.browserScope !== browserScope) return blocked("Claim not found in this browser.", 404);
      if (existing.signature !== signature || existing.messageHash !== messageDigest(message)) return blocked("Attempt ID belongs to a different signed claim.");
      return detail(existing);
    }
    if (!prepared || (browserScope && prepared.browserScope !== browserScope) || prepared.preview.wallet !== wallet || !Buffer.from(message).equals(Buffer.from(prepared.transaction.message.serialize()))) {
      return blocked("The signed transaction differs from the claim preparation.", 400);
    }
    const { preview } = prepared;
    if (!this.sendingEnabled) return blocked("Claim sending is disabled.");
    if (Date.now() >= preview.expiresAtMs) return blocked("Claim preparation expired.");

    const context = this.context(wallet, preview);
    const [current, height] = await Promise.all([
      readClaimTerms(context).catch(error => {
        if (error instanceof ClaimBlocked) return blocked(error.message);
        return blocked("Devnet claim evidence is unavailable.", 503);
      }),
      context.connection.getBlockHeight("confirmed"),
      this.assertUnreserved(wallet, preview.market),
    ]);
    if (JSON.stringify(current.terms) !== JSON.stringify(termsFrom(preview)) ||
        JSON.stringify(current.resolution) !== JSON.stringify(preview.resolution) ||
        height > prepared.lastValidBlockHeight || Date.now() >= preview.expiresAtMs) return blocked("Claim terms changed or expired. Prepare a fresh claim.");
    const row = {
      id: attemptId, wallet, browserScope: prepared.browserScope, group: preview.group, market: preview.market, legIndex: preview.legIndex, signature,
      ...current.terms, feeLamports: preview.networkFeeLamports, messageHash: messageDigest(message),
      blockhash: tx.message.recentBlockhash, blockhashContextSlot: prepared.blockhashContextSlot,
      lastValidBlockHeight: prepared.lastValidBlockHeight, state: "prepared_unsent", finalizedSlot: null,
    };
    const fresh = await this.db.$transaction(async db => {
      const reservation = await createSkippingDuplicates(row => db.manualExecutionReservation.create(row), [{ wallet, market: preview.market, attemptId }]);
      if (!reservation.count) return false;
      const recorded = await createSkippingDuplicates(row => db.trackedClaimAttempt.create(row), [row]);
      if (!recorded.count) {
        await db.manualExecutionReservation.deleteMany({ where: { attemptId } });
        return false;
      }
      return true;
    });
    if (!fresh) {
      const prior = await this.db.trackedClaimAttempt.findFirst({ where: { id: attemptId, wallet } });
      if (prior?.signature === signature && prior.messageHash === row.messageHash) return detail(prior);
      return blocked("An active transaction is already recorded. Reconcile it first.");
    }
    this.preparations.delete(attemptId);
    if (Date.now() < preview.expiresAtMs) {
      const acquired = await this.db.$transaction(async db => {
        if (this.hosted && !await this.hosted.lock(db, attemptId, "claim", preview.group, row)) return { count: 0 };
        return db.trackedClaimAttempt.updateMany({
          where: { id: attemptId, state: "prepared_unsent" }, data: { state: "broadcasting" },
        });
      });
      if (acquired.count && Date.now() < preview.expiresAtMs) {
        try {
          const returned = await context.connection.sendRawTransaction(raw, {
            maxRetries: 0, skipPreflight: false, preflightCommitment: "confirmed", minContextSlot: preview.simulationSlot,
          });
          if (returned === signature) await this.db.trackedClaimAttempt.updateMany({
            where: { id: attemptId, state: "broadcasting" }, data: { state: "submitted" },
          });
        } catch {
          // Keep the recorded signature for reconciliation after an uncertain send.
        }
      }
    }
    return detail(await this.db.trackedClaimAttempt.findUniqueOrThrow({ where: { id: attemptId } }));
  }

  async list(wallet: string, market: string, browserScope?: string) {
    const rows = await this.db.trackedClaimAttempt.findMany({ where: { wallet, market, browserScope }, take: 26, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
    return { claims: rows.slice(0, 25).map(detail), truncated: rows.length > 25 };
  }

  async reconcile(wallet: string, attemptId: string, browserScope?: string) {
    const attempt = await this.db.trackedClaimAttempt.findFirst({ where: { id: attemptId, wallet, browserScope } });
    if (!attempt) return blocked("Claim attempt not found.", 404);
    if (!OPEN_ATTEMPT_STATES.includes(attempt.state)) return detail(attempt);
    if (!validLegIndex(attempt.legIndex, MAX_OUTCOMES) ||
        (attempt.winningSide !== "yes" && attempt.winningSide !== "no")) return blocked("Claim journal identity is inconsistent.");
    const context = this.context(wallet, { group: attempt.group, market: attempt.market, legIndex: attempt.legIndex });
    const receipt = attempt.state === "prepared_unsent" ? null : await readCommittedManualReceipt({ ...context, signature: attempt.signature, messageHash: attempt.messageHash })
      .catch(() => blocked("Finalized claim receipt is unavailable. The claim remains reserved.", 503));
    if (!receipt) {
      const absence = attempt.state === "prepared_unsent" || attempt.state === "mismatch"
        ? null : await readFinalizedAbsence(context.connection, this.network, attempt);
      const state = attempt.state === "prepared_unsent" ? "expired_unsent" : absence ? "expired_absent" : null;
      if (state) await this.db.$transaction(async db => {
        const changed = await db.trackedClaimAttempt.updateMany({
          where: { id: attempt.id, state: attempt.state },
          data: { state, absenceEvidence: absence ? JSON.stringify(absence) : null },
        });
        if (changed.count) await db.manualExecutionReservation.deleteMany({ where: { wallet, market: attempt.market, attemptId } });
      });
      return detail(await this.db.trackedClaimAttempt.findUniqueOrThrow({ where: { id: attemptId } }));
    }

    const claim = termsFrom({ ...attempt, winningSide: attempt.winningSide });
    let state = "mismatch";
    if (receipt.walletFeeLamports === attempt.feeLamports && !receipt.trade) {
      if (receipt.outcome === "failed") state = "failed";
      else {
        const targets = new Map([[claim.yesMint, claim.yesBurnMicro], [claim.noMint, claim.noBurnMicro]]);
        const amounts = (mint: string) => receipt.balances.filter(row => row.mint === mint);
        const sum = (mint: string, key: "preMicro" | "postMicro") => amounts(mint).reduce((total, row) => total + BigInt(row[key]), 0n);
        if ([...targets].every(([mint, burned]) => sum(mint, "preMicro") === BigInt(burned) && sum(mint, "postMicro") === 0n) &&
            sum(this.network.collateralMint, "postMicro") - sum(this.network.collateralMint, "preMicro") === BigInt(claim.collateralMicro)) {
          receipt.claim = claim;
          state = "reconciled";
        }
      }
    }

    await this.db.$transaction(async db => {
      const changed = await db.trackedClaimAttempt.updateMany({
        where: { id: attempt.id, state: attempt.state },
        data: { state, finalizedSlot: state === "mismatch" ? null : receipt.slot },
      });
      if (!changed.count || state === "mismatch") return;
      if (state === "reconciled" || RELEASED_ATTEMPT_STATES.includes(state)) {
        await db.manualExecutionReservation.deleteMany({ where: { wallet, market: attempt.market, attemptId } });
      }
      await new PortfolioLedger(db, this.network.collateralMint).ingestVerified(receipt);
      if (state === "reconciled") await publishNotification(db, {
        wallet: attempt.browserScope ? `browser:${attempt.browserScope}` : wallet, eventKey: `claim-confirmed:${attempt.signature}`, kind: "claim_confirmed", severity: "info",
        title: "Claim reconciled", message: "The finalized claim burned both outcome balances and paid the verified collateral amount.",
        href: `/settle?group=${attempt.group}&market=${attempt.market}&leg=${attempt.legIndex}`,
      });
    });
    return detail(await this.db.trackedClaimAttempt.findUniqueOrThrow({ where: { id: attemptId } }));
  }
}
