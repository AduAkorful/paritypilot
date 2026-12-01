import { createHash, randomUUID } from "node:crypto";
import type { PrismaClient, TrackedBasketPlan } from "@prisma/client";
import { PublicKey } from "@solana/web3.js";
import { basketPosition, validTrackingBudget, commitmentFitsBudget, receiptMatchesManualPurchase, createManualBasket, manualBasketStatus, transitionManualBasket, type ManualBasket, type TrackedBasket, type TrackedBasketInspection, type TrackedBasketList, type WalletReceipt } from "@paritypilot/domain";
import { assertDevnetSendAllowed, ManualBuyPreviewBlocked, openReadClient, prepareManualBuy, prepareOutcomeExit, readFinalizedAbsence, readBasketNoBalances, readCommittedManualReceipt, readWalletOutcomeBalances, verifyManualBuyCommitment, type NetworkConfig } from "@paritypilot/protocol";
import type { CatalogService } from "../catalog/service.js";
import { CatalogRequestError } from "../catalog/service.js";
import { PortfolioLedger, walletReceiptPayload } from "../portfolio/service.js";
import { publishNotification } from "../notifications/service.js";
import type { HostedPolicy } from "./hosted-policy.js";
import { OPEN_ATTEMPT_STATES, RELEASED_ATTEMPT_STATES } from "./send-state.js";
import { compareAndSetBasket } from "./prisma-store.js";

type Leg = { market: string; mint: string };
const bad = (message: string, status = 409): never => { throw new CatalogRequestError(message, status); };
export const uuid = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const reads = { open: openReadClient, receipt: readCommittedManualReceipt, balances: readWalletOutcomeBalances, commitment: verifyManualBuyCommitment, basketBalances: readBasketNoBalances };
type TrackingReads = Omit<typeof reads, "basketBalances"> & { basketBalances?: typeof readBasketNoBalances };

export class BasketTrackingService {
  constructor(private readonly db: PrismaClient, private readonly catalog: CatalogService, private readonly network: NetworkConfig, private readonly chain: TrackingReads = reads) { assertDevnetSendAllowed(network); }
  private async owned(wallet: string, id: string) {
    const plan = await this.db.trackedBasketPlan.findFirst({ where: { id, wallet } });
    const row = plan && await this.db.manualBasket.findFirst({ where: { id, wallet } });
    if (!plan || !row) return bad("Basket not found.", 404);
    const basket = JSON.parse(row.state) as ManualBasket;
    const legs = JSON.parse(plan.legs) as [Leg, Leg, Leg];
    if (basket.wallet !== wallet || basket.id !== id || legs.length !== 3 || legs.some((l, i) => l.market !== basket.legs[i]?.address)) throw new Error("Stored basket identity mismatch");
    return { plan, basket, legs, version: row.version };
  }
  private async eligible(groupAddress: string) {
    const group = await this.catalog.get(groupAddress);
    const decision = group && this.catalog.currentDecision(group, Math.floor(Date.now() / 1000));
    const audits = group && await this.catalog.approvals(groupAddress);
    if (!group || !decision?.integrityOk || group.approvalStatus !== "approved" || !group.approvedFingerprint || decision.fingerprint !== group.approvedFingerprint || !audits?.some(a => a.newStatus === "approved" && a.fingerprint === group.approvedFingerprint && a.reviewEvidence)) return bad("A fresh group with reviewed rules and matching approval is required.");
    return group;
  }
  async create(wallet: string, input: { requestId: string; groupAddress: string; budgetMicro: string; acknowledgeManualRisk: boolean }): Promise<TrackedBasket> {
    if (!uuid(input.requestId) || input.acknowledgeManualRisk !== true || !validTrackingBudget(input.budgetMicro)) return bad("Tracking requires a request ID, manual-risk acknowledgement and a budget up to 100 mUSDC.", 400);
    const existing = await this.db.trackedBasketPlan.findUnique({ where: { wallet_requestId: { wallet, requestId: input.requestId } } });
    if (existing) { this.sameCreation(existing, input); return this.get(wallet, existing.id); }
    const group = await this.eligible(input.groupAddress);
    const { client } = this.chain.open(this.network);
    const legs = group.observation!.legs.map(({ address: market }) => ({ market, mint: client.noMint(new PublicKey(market)).toBase58() }));
    if (legs.length !== 3) return bad("Expected three reviewed legs.");
    const id = randomUUID();
    const basket = transitionManualBasket(createManualBasket(id, wallet, legs.map(l => l.market) as [string, string, string]), { type: "acknowledge" });
    // Stable request identity survives lost responses and duplicate browser clicks.
    const actualId = await this.db.$transaction(async tx => {
      const made = await tx.trackedBasketPlan.createMany({ data: [{ id, wallet, requestId: input.requestId, groupAddress: group.groupAddress, fingerprint: group.approvedFingerprint!, budgetMicro: input.budgetMicro, legs: JSON.stringify(legs) }], skipDuplicates: true });
      if (!made.count) {
        const old = await tx.trackedBasketPlan.findUniqueOrThrow({ where: { wallet_requestId: { wallet, requestId: input.requestId } } });
        this.sameCreation(old, input); return old.id;
      }
      await tx.manualBasket.create({ data: { id, wallet, version: 0, state: JSON.stringify(basket) } });
      return id;
    });
    return this.get(wallet, actualId);
  }
  private sameCreation(plan: TrackedBasketPlan, input: { groupAddress: string; budgetMicro: string }) {
    if (plan.groupAddress !== input.groupAddress || plan.budgetMicro !== input.budgetMicro) bad("Request ID was used for a different plan.");
  }
  async list(wallet: string): Promise<TrackedBasketList> {
    const plans = await this.db.trackedBasketPlan.findMany({ where: { wallet }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 26 });
    return { wallet, baskets: await Promise.all(plans.slice(0, 25).map(p => this.get(wallet, p.id))), truncated: plans.length > 25, executionEnabled: false };
  }
  async get(wallet: string, id: string): Promise<TrackedBasket> {
    const { plan, basket, version } = await this.owned(wallet, id);
    const attempts = await this.db.trackedExecutionAttempt.findMany({ where: { wallet, basketId: id }, orderBy: [{ leg: "asc" }, { createdAt: "desc" }, { id: "desc" }], select: { id: true, leg: true, signature: true, state: true, kind: true } });
    const failed = basket.legs.some(leg => leg.status === "failed");
    const legacyReservation = failed && await this.db.manualExecutionReservation.findUnique({ where: { basketId: id } });
    const recovery = legacyReservation ? "Reconcile the prior failure before starting another basket for this market."
      : failed ? "The previous attempt failed. Review current exposure before creating a new basket."
      : basket.legs.some(leg => ["submitted", "unknown", "confirmed"].includes(leg.status)) ? "Reconcile the recorded signature before approving another leg."
      : basket.legs.some(leg => leg.status === "reconciled") ? "Review current exposure before authorizing another leg."
      : "No leg has settled yet.";
    return { id, wallet, groupAddress: plan.groupAddress, budgetMicro: plan.budgetMicro, version, basket,
      status: manualBasketStatus(basket), attempts, executionEnabled: false, recovery };
  }
  async previewFirstLeg(wallet: string, id: string, version: number) {
    return (await this.prepareFirstLeg(wallet, id, version)).preview;
  }
  /** Internal orchestration seam. HTTP only exposes the preview. */
  async prepareFirstLeg(wallet: string, id: string, version: number) {
    return this.prepareLeg(wallet, id, version, 0);
  }
  async previewSecondLeg(wallet: string, id: string, version: number) {
    return (await this.prepareLeg(wallet, id, version, 1)).preview;
  }
  async prepareLeg(wallet: string, id: string, version: number, legIndex: 0 | 1 | 2) {
    const current = await this.owned(wallet, id);
    if (current.version !== version || current.basket.stopped || !current.basket.acknowledged ||
      current.basket.legs.some((leg, i) => leg.status !== (i < legIndex ? "reconciled" : "ready"))) {
      return bad("Preview requires an unchanged acknowledged basket with reconciled prior legs and no pending attempt.");
    }
    const group = await this.eligible(current.plan.groupAddress);
    if (group.approvedFingerprint !== current.plan.fingerprint) return bad("Basket approval changed.");
    const assertUnreserved = async () => {
      const reserved = await this.db.manualExecutionReservation.findFirst({
        where: { wallet, OR: [{ basketId: id }, { market: { in: current.legs.map(leg => leg.market) } }] },
      });
      if (reserved) return bad("A conflicting wallet market has an unresolved attempt.");
    };
    await assertUnreserved();
    const [reconciledFirstLeg, reconciledSecondLeg] = await Promise.all([
      legIndex > 0 ? this.reconciledLeg(wallet, id, 0) : undefined,
      legIndex > 1 ? this.reconciledLeg(wallet, id, 1) : undefined,
    ]);
    const { client } = this.chain.open(this.network);
    const { preview: result, transaction, lastValidBlockHeight, blockhashContextSlot } = await prepareManualBuy({
      client, network: this.network, wallet: new PublicKey(wallet), groupAddress: new PublicKey(current.plan.groupAddress),
      markets: current.legs.map(leg => new PublicKey(leg.market)) as [PublicKey, PublicKey, PublicKey],
      fingerprint: current.plan.fingerprint, source: group.source, budgetMicro: BigInt(current.plan.budgetMicro), reconciledFirstLeg, reconciledSecondLeg,
    }).catch(error => {
      if (error instanceof ManualBuyPreviewBlocked) return bad(error.message);
      return bad("Devnet could not verify the leg simulation. Try again with fresh state.", 503);
    });
    const [latest, currentGroup] = await Promise.all([this.owned(wallet, id), this.eligible(current.plan.groupAddress), assertUnreserved()]);
    if (latest.version !== version || currentGroup.decisionVersion !== group.decisionVersion || currentGroup.approvedFingerprint !== group.approvedFingerprint || currentGroup.source !== group.source ||
      result.outputMint !== current.legs[legIndex].mint || Date.now() >= result.expiresAtMs) return bad("Basket state, approval or quote changed during simulation.");
    return { preview: { id, version, executionEnabled: false, ...result }, transaction, lastValidBlockHeight, blockhashContextSlot, source: group.source, decisionVersion: group.decisionVersion };
  }
  private async reconciledLeg(wallet: string, basketId: string, leg: 0 | 1) {
    const attempt = await this.db.trackedExecutionAttempt.findFirst({ where: { wallet, basketId, leg, state: "reconciled", kind: "buy" } });
    if (!attempt?.receiptHash) return bad("A reconciled prior-leg receipt is required.");
    const stored = await this.db.walletReceipt.findUnique({
      where: { wallet_market_signature: { wallet, market: attempt.market, signature: attempt.signature } },
    });
    if (!stored || stored.payloadHash !== attempt.receiptHash || createHash("sha256").update(stored.payload).digest("hex") !== stored.payloadHash) {
      return bad("Prior-leg receipt identity could not be verified.");
    }
    const receipt = JSON.parse(stored.payload) as WalletReceipt;
    const outcomes = receipt.balances.filter(balance => balance.mint === attempt.mint);
    if (!receiptMatchesManualPurchase(receipt, attempt) || outcomes.length !== 1 || !receipt.trade) return bad("Prior-leg collateral cost or output is unavailable.");
    const projection = await new PortfolioLedger(this.db, this.network.collateralMint).read(wallet, attempt.market);
    const acquired = BigInt(receipt.trade.quantityMicro);
    const attributed = projection.lots.filter(lot => lot.basketId === basketId && lot.mint === attempt.mint).reduce((sum, lot) => sum + lot.quantity.amount, 0n);
    if (attributed !== acquired) return bad("Prior-leg basket holdings have changed since purchase.");
    return { spent: BigInt(receipt.trade.collateralMicro), acquired, walletNo: BigInt(outcomes[0]!.postMicro) };
  }
  async stop(wallet: string, id: string, version: number): Promise<TrackedBasket> {
    const current = await this.owned(wallet, id);
    if (current.version !== version) return bad("Basket changed; reload before stopping.");
    await this.db.$transaction(async tx => {
      if (!await compareAndSetBasket(tx, version, transitionManualBasket(current.basket, { type: "wallet_changed" }))) bad("Basket reservation conflict.");
    });
    return this.get(wallet, id);
  }
  private async reductionTarget(wallet: string, basketId: string, version: number, index: 0 | 1 | 2) {
    const current = await this.owned(wallet, basketId);
    if (current.version !== version || current.basket.legs[index].status !== "reconciled" ||
        current.basket.legs.every(leg => leg.status === "reconciled")) return bad("Reduce requires a current incomplete basket with a settled acquisition.");
    const group = await this.eligible(current.plan.groupAddress);
    if (group.approvedFingerprint !== current.plan.fingerprint) return bad("Basket approval changed.");
    const leg = current.legs[index];
    const reservation = await this.db.manualExecutionReservation.findFirst({
      where: { wallet, OR: [{ basketId }, { market: { in: current.legs.map(item => item.market) } }] },
    });
    if (reservation) return bad("Reconcile pending transactions before reducing exposure.");
    const projection = await new PortfolioLedger(this.db, this.network.collateralMint).read(wallet, leg.market);
    const lots = projection.lots.filter(lot => lot.mint === leg.mint);
    let quantity = 0n, cost: bigint | null = 0n;
    for (const lot of lots) {
      if (lot.basketId !== basketId) break;
      quantity += lot.quantity.amount;
      cost = lot.remainingCost === null || cost === null ? null : cost + lot.remainingCost.amount;
    }
    const walletQuantity = lots.reduce((sum, lot) => sum + lot.quantity.amount, 0n);
    if (!quantity) return bad("The FIFO ledger has no sellable quantity attributable to this basket.");
    return { group, leg, quantity, walletQuantity, cost };
  }

  async prepareReduction(wallet: string, id: string, version: number, leg: 0 | 1 | 2) {
    const target = await this.reductionTarget(wallet, id, version, leg);
    const { client } = this.chain.open(this.network, 3_000);
    const prepared = await prepareOutcomeExit(client, this.network, new PublicKey(wallet), new PublicKey(target.leg.market),
      new PublicKey(target.leg.mint), { quantity: target.quantity, observedWalletQuantity: target.walletQuantity, group: new PublicKey(target.group.groupAddress) })
      .catch(() => bad("Could not verify a fresh recovery simulation. Refresh and try again."));
    const { preview, ...details } = prepared;
    const minimum = BigInt(preview.minimumOutputMicro);
    return { ...details, decisionVersion: target.group.decisionVersion, preview: {
      ...preview, id, version, legIndex: leg, wallet, groupAddress: target.group.groupAddress, marketAddress: target.leg.market,
      creatorAuthority: details.creatorAuthority, expiresAtMs: details.expiresAtMs, estimatedMinimumResultMicro: target.cost === null ? null : (minimum - target.cost).toString(),
    } };
  }

  async recordSignedReduction(input: { wallet: string; basketId: string; version: number; id: string; leg: 0 | 1 | 2;
    quoteId: string; message: Uint8Array; signature: string; inputMicro: string; minimumMicro: string;
    validity: { blockhash: string; blockhashContextSlot: number; lastValidBlockHeight: number } }) {
    const target = await this.reductionTarget(input.wallet, input.basketId, input.version, input.leg);
    const { client } = this.chain.open(this.network);
    const commitment = this.chain.commitment({ client, network: this.network, wallet: input.wallet, market: target.leg.market,
      message: input.message, signature: input.signature, inputMicro: input.inputMicro, minimumMicro: input.minimumMicro, direction: "noToUsdc" });
    if (commitment.mint !== target.leg.mint || target.quantity !== BigInt(input.inputMicro)) return bad("Recovery quantity changed.");
    await this.db.$transaction(async tx => {
      const [row] = await tx.$queryRaw<Array<{ version: number }>>`
        SELECT "version" FROM "ManualBasket" WHERE "id" = ${input.basketId} FOR UPDATE`;
      if (row?.version !== input.version) return bad("Basket changed. Prepare recovery again.");
      const held = await tx.manualExecutionReservation.createMany({ data: [{ wallet: input.wallet, market: target.leg.market,
        basketId: input.basketId, attemptId: input.id }], skipDuplicates: true });
      if (!held.count) return bad("Another transaction is already awaiting reconciliation.");
      await tx.trackedExecutionAttempt.create({ data: { id: input.id, basketId: input.basketId, wallet: input.wallet,
        leg: input.leg, market: target.leg.market, kind: "reduce", quoteId: input.quoteId, ...commitment,
        ...input.validity, state: "prepared_unsent" } });
      await tx.manualBasket.update({ where: { id: input.basketId }, data: { version: { increment: 1 } } });
    });
  }

  async recordedSubmission(wallet: string, basketId: string, id: string, signature: string, messageHash: string) {
    const attempt = await this.db.trackedExecutionAttempt.findFirst({ where: { wallet, basketId, id } });
    if (!attempt) return null;
    if (attempt.signature !== signature || attempt.messageHash !== messageHash) return bad("Attempt identity was reused.");
    return { signature, status: attempt.state === "submitted" ? "submitted" as const : "reconcile_required" as const };
  }

  async beginBroadcast(id: string, hosted?: HostedPolicy) {
    return this.db.$transaction(async tx => {
      const attempt = await tx.trackedExecutionAttempt.findUnique({ where: { id }, select: { basketId: true, kind: true, wallet: true, market: true, messageHash: true, plan: { select: { groupAddress: true } } } });
      if (!attempt || (hosted && !await hosted.lock(tx, id, attempt.kind === "reduce" ? "reduce" : "buy", attempt.plan.groupAddress, attempt))) return false;
      const [row] = await tx.$queryRaw<Array<{ state: string }>>`
        SELECT "state" FROM "ManualBasket" WHERE "id" = ${attempt.basketId} FOR UPDATE`;
      const basket = row ? JSON.parse(row.state) as ManualBasket : null;
      if (!basket || (attempt.kind === "buy" && (basket.stopped || !basket.legs.some(leg => leg.attemptId === id)))) return false;
      return (await tx.trackedExecutionAttempt.updateMany({
        where: { id, state: "prepared_unsent" }, data: { state: "broadcasting" },
      })).count === 1;
    });
  }

  async noteSubmitted(id: string) {
    await this.db.trackedExecutionAttempt.updateMany({ where: { id, state: "broadcasting" }, data: { state: "submitted" } });
  }

  /** Internal commitment and reservation boundary. Call before broadcasting exact, verified bytes. */
  async recordSignedAttempt(input: { wallet: string; basketId: string; version: number; id: string; leg: 0 | 1 | 2; quoteId: string; message: Uint8Array; signature: string; inputMicro: string; minimumMicro: string; validity?: { blockhash: string; blockhashContextSlot: number; lastValidBlockHeight: number } }) {
    if (!uuid(input.id) || !input.quoteId || ![0, 1, 2].includes(input.leg)) return bad("Invalid attempt identity.", 400);
    const current = await this.owned(input.wallet, input.basketId);
    const { client } = this.chain.open(this.network);
    // Commitment validation does not enable signing or substitute for fresh quote/simulation checks.
    const commitment = this.chain.commitment({ client, network: this.network, wallet: input.wallet, market: current.legs[input.leg].market, message: input.message, signature: input.signature, inputMicro: input.inputMicro, minimumMicro: input.minimumMicro });
    if (commitment.mint !== current.legs[input.leg].mint) return bad("Plan mint differs from signed transaction.");
    const existing = await this.db.trackedExecutionAttempt.findUnique({ where: { id: input.id } });
    if (existing) {
      if (existing.wallet !== input.wallet || existing.basketId !== input.basketId || existing.leg !== input.leg || existing.messageHash !== commitment.messageHash || existing.signature !== input.signature || existing.quoteId !== input.quoteId || existing.inputMicro !== input.inputMicro || existing.minimumMicro !== input.minimumMicro) return bad("Attempt identity was reused.");
      return this.get(input.wallet, input.basketId);
    }
    if (current.version !== input.version) return bad("Basket changed; reload before recording.");
    const group = await this.eligible(current.plan.groupAddress);
    if (group.approvedFingerprint !== current.plan.fingerprint) return bad("Basket approval changed.");
    let next = transitionManualBasket(current.basket, { type: "prepare", leg: input.leg, wallet: input.wallet, attemptId: input.id, quoteId: input.quoteId });
    next = transitionManualBasket(next, { type: "unknown", leg: input.leg, attemptId: input.id, signature: input.signature });
    await this.db.$transaction(async tx => {
      const [locked] = await tx.$queryRaw<Array<{ version: number }>>`
        SELECT "version" FROM "ManualBasket" WHERE "id" = ${input.basketId} FOR UPDATE`;
      if (locked?.version !== input.version) return bad("Basket version changed.");
      const attempts = await tx.trackedExecutionAttempt.findMany({ where: { basketId: input.basketId, kind: "buy", state: { notIn: RELEASED_ATTEMPT_STATES } } });
      if (!commitmentFitsBudget(current.plan.budgetMicro, attempts.map(a => a.inputMicro), input.inputMicro)) return bad("Committed inputs exceed the basket budget.");
      // Reserve with awaiting_signature state; persist unknown state in the same transaction.
      const waiting = transitionManualBasket(current.basket, { type: "prepare", leg: input.leg, wallet: input.wallet, attemptId: input.id, quoteId: input.quoteId });
      if (!await compareAndSetBasket(tx, input.version, waiting)) return bad("Wallet market is reserved by another attempt.");
      if (await tx.trackedClaimAttempt.findFirst({ where: { wallet: input.wallet, market: current.legs[input.leg].market, state: { in: OPEN_ATTEMPT_STATES } } })) {
        return bad("A claim is awaiting reconciliation for this wallet and market.");
      }
      await tx.manualBasket.update({ where: { id: input.basketId }, data: { state: JSON.stringify(next) } });
      await tx.trackedExecutionAttempt.create({ data: { id: input.id, wallet: input.wallet, basketId: input.basketId, leg: input.leg, market: current.legs[input.leg].market, mint: commitment.mint, signature: commitment.signature, messageHash: commitment.messageHash, quoteId: input.quoteId, inputMicro: commitment.inputMicro, minimumMicro: commitment.minimumMicro, ...input.validity, state: input.validity ? "prepared_unsent" : "recorded" } });
    });
    return this.get(input.wallet, input.basketId);
  }
  async reconcile(wallet: string, id: string): Promise<TrackedBasketInspection<bigint>> {
    const current = await this.owned(wallet, id);
    const legacyFailure = current.basket.legs.find(leg => leg.status === "failed");
    const reservation = legacyFailure && await this.db.manualExecutionReservation.findUnique({ where: { basketId: id } });
    const attempt = await this.db.trackedExecutionAttempt.findFirst({
      where: { wallet, basketId: id, OR: [
        { state: { in: OPEN_ATTEMPT_STATES } },
        ...(reservation?.attemptId === legacyFailure?.attemptId && reservation ? [{ id: reservation.attemptId, state: "failed", receiptHash: { not: null } }] : []),
      ] },
      orderBy: { leg: "asc" },
    });
    if (!attempt) return this.inspect(wallet, id);
    let receipt: WalletReceipt | null = null;
    let absence: Awaited<ReturnType<typeof readFinalizedAbsence>> = null;
    let state = attempt.state === "prepared_unsent" ? "expired_unsent" : "unknown";
    try {
      if (attempt.state !== "prepared_unsent") {
        const { client, connection } = this.chain.open(this.network, 3_000);
        receipt = await this.chain.receipt({ client, network: this.network, wallet: new PublicKey(wallet), market: new PublicKey(attempt.market), signature: attempt.signature, messageHash: attempt.messageHash });
        if (receipt) {
          if (receipt.wallet !== wallet || receipt.market !== attempt.market || receipt.signature !== attempt.signature) throw new Error("Receipt identity mismatch");
          if (receipt.outcome === "failed") state = "failed";
          else if (attempt.kind === "reduce" ? receipt.trade?.kind === "sell" &&
            receipt.trade.mint === attempt.mint && receipt.trade.quantityMicro === attempt.inputMicro &&
            BigInt(receipt.trade.collateralMicro) >= BigInt(attempt.minimumMicro) : receiptMatchesManualPurchase(receipt, attempt)) state = "reconciled";
          else state = "mismatch";
        } else if (attempt.state !== "mismatch") {
          absence = await readFinalizedAbsence(connection, this.network, attempt);
          if (absence) state = "expired_absent";
        }
      }
    } catch { state = attempt.state === "mismatch" ? "mismatch" : "unknown"; }
    if (attempt.state === "mismatch" && state === "unknown") state = "mismatch";
    if (attempt.state === "failed" && (state !== "failed" || !receipt ||
        createHash("sha256").update(walletReceiptPayload(receipt)).digest("hex") !== attempt.receiptHash)) return this.inspect(wallet, id);
    await this.db.$transaction(async tx => {
      // Lock the basket first, matching the broadcaster's transaction order.
      const [locked] = await tx.$queryRaw<Array<{ version: number }>>`
        SELECT "version" FROM "ManualBasket" WHERE "id" = ${id} FOR UPDATE`;
      if (locked?.version !== current.version) return bad("Basket changed during reconciliation; reload.");
      const changed = await tx.trackedExecutionAttempt.updateMany({
        where: { id: attempt.id, state: attempt.state },
        data: { state, absenceEvidence: absence ? JSON.stringify(absence) : null,
          receiptHash: receipt && ["failed", "reconciled"].includes(state) ? createHash("sha256").update(walletReceiptPayload(receipt)).digest("hex") : null },
      });
      if (!changed.count) return;
      const ledger = new PortfolioLedger(tx, this.network.collateralMint);
      if (receipt && ["failed", "reconciled"].includes(state)) await ledger.ingestVerified(receipt);
      let basket = current.basket;
      if (attempt.kind === "reduce") {
        if (state === "reconciled") basket = { ...basket, stopped: true };
        if (state === "reconciled" || RELEASED_ATTEMPT_STATES.includes(state)) {
          await tx.manualExecutionReservation.deleteMany({ where: { wallet, market: attempt.market, attemptId: attempt.id } });
        }
      } else if (RELEASED_ATTEMPT_STATES.includes(state)) {
        if (attempt.state !== "failed") {
          basket = transitionManualBasket(basket, { type: "retry_ready", leg: attempt.leg as 0 | 1 | 2, attemptId: attempt.id, signature: attempt.signature });
        }
        await tx.manualExecutionReservation.deleteMany({ where: { wallet, market: attempt.market, attemptId: attempt.id } });
      }
      else if (state === "reconciled" && receipt?.trade) {
        basket = transitionManualBasket(basket, { type: "confirmed", leg: attempt.leg as 0 | 1 | 2, attemptId: attempt.id, signature: attempt.signature });
        basket = transitionManualBasket(basket, { type: "reconciled", leg: attempt.leg as 0 | 1 | 2, attemptId: attempt.id, signature: attempt.signature, acquiredMicro: receipt.trade.quantityMicro });
      } else if (basket.legs[attempt.leg]?.status === "submitted") basket = transitionManualBasket(basket, { type: "unknown", leg: attempt.leg as 0 | 1 | 2, attemptId: attempt.id, signature: attempt.signature });
      if (!await compareAndSetBasket(tx, current.version, basket)) return bad("Basket changed during reconciliation; reload.");
      const released = RELEASED_ATTEMPT_STATES.includes(state);
      await publishNotification(tx, {
        wallet, eventKey: `attempt:${attempt.id}:${state}`,
        kind: state === "reconciled" ? "trade_confirmed" : released ? "execution_failed" : "execution_unknown",
        severity: state === "reconciled" ? "info" : "critical",
        title: state === "reconciled" ? attempt.kind === "reduce" ? "Recovery sale reconciled" : "Trade reconciled" : released ? "Trade attempt closed" : "Transaction needs reconciliation",
        message: state === "reconciled" ? attempt.kind === "reduce" ? "The finalized receipt matched the approved exposure reduction." : "The finalized receipt matched the recorded basket leg."
          : released ? "No purchase settled. Review current exposure and fresh terms before approving another leg."
          : "Review the recorded signature before further action.",
        href: `/progress?id=${id}&group=${current.plan.groupAddress}`,
      });
      if (basket.legs.some(l => l.status === "reconciled") && !basket.legs.every(l => l.status === "reconciled")) await publishNotification(tx, { wallet, eventKey: `basket:${id}:partial:${attempt.id}`, kind: "basket_incomplete", severity: "critical", title: "Incomplete basket observed", message: "Only some leg acquisitions were reconciled at this point. Review current exposure before another action.", href: `/progress?id=${id}&group=${current.plan.groupAddress}` });
    });
    return this.inspect(wallet, id);
  }
  async inspect(wallet: string, id: string): Promise<TrackedBasketInspection<bigint>> {
    const observedAtUnix = Math.floor(Date.now() / 1000);
    const current = await this.owned(wallet, id);
    const { client } = this.chain.open(this.network);
    const owner = new PublicKey(wallet);
    const observations = this.chain.basketBalances
      ? await this.chain.basketBalances({ client, network: this.network, wallet: owner, markets: current.legs.map(l => new PublicKey(l.market)) })
        .then(results => current.legs.map(l => results.find(o => o.mint === l.mint)), () => current.legs.map(() => undefined))
      : await Promise.all(current.legs.map(async leg => {
        try { return (await this.chain.balances({ client, network: this.network, wallet: owner, market: new PublicKey(leg.market) })).find(o => o.mint === leg.mint); } catch { return undefined; }
      }));
    const ledger = new PortfolioLedger(this.db, this.network.collateralMint);
    const projections = await Promise.all(current.legs.map(l => ledger.read(wallet, l.market)));
    const pendingReduction = await this.db.trackedExecutionAttempt.findFirst({ where: { wallet, basketId: id, kind: "reduce", state: { in: OPEN_ATTEMPT_STATES } }, select: { id: true } });
    const unresolved = pendingReduction !== null || current.basket.legs.some(l => ["awaiting_signature", "submitted", "unknown", "confirmed"].includes(l.status));
    const latest = await this.get(wallet, id);
    if (latest.version !== current.version) return bad("Basket changed during balance observation; verify and inspect again.");
    const purchaseIds = new Set(latest.attempts.filter(attempt => attempt.kind !== "reduce").map(attempt => attempt.signature));
    const reductionIds = new Set(latest.attempts.filter(attempt => attempt.kind === "reduce").map(attempt => attempt.signature));
    let acquisition = 0n, reduction = 0n, claim = 0n, realized = 0n, feeLamports = 0n, sharedFeeLamports = 0n;
    let realizedKnown = true, hasAllocation = false;
    const complete = projections.every(projection => projection.issues.length === 0) && !unresolved;
    const countedFees = new Set<string>();
    for (const projection of projections) {
      for (const receipt of projection.activity) {
        const acquisitionForBasket = receipt.basketId === id && receipt.trade?.kind === "buy";
        const allocations = receipt.allocations.filter(allocation => allocation.basketId === id);
        if (acquisitionForBasket && receipt.trade) acquisition += BigInt(receipt.trade.collateralMicro);
        for (const allocation of allocations) {
          hasAllocation = true;
          if (allocation.collateralResult === null) realizedKnown = false;
          else realized += allocation.collateralResult.amount;
          if (receipt.claim) claim += allocation.proceeds?.amount ?? 0n;
          if (receipt.trade?.kind === "sell") reduction += allocation.proceeds?.amount ?? 0n;
        }
        if (countedFees.has(receipt.signature) || (!allocations.length && !purchaseIds.has(receipt.signature) && !reductionIds.has(receipt.signature))) continue;
        countedFees.add(receipt.signature);
        if (allocations.length && allocations.length !== receipt.allocations.length) sharedFeeLamports += BigInt(receipt.walletFeeLamports);
        else feeLamports += BigInt(receipt.walletFeeLamports);
      }
    }
    const receipts = { acquisitionMicro: complete ? acquisition : null, reductionMicro: complete ? reduction : null,
      claimMicro: complete ? claim : null, realizedMicro: complete && realizedKnown && hasAllocation ? realized : null, feeLamports, sharedFeeLamports };
    return { ...latest, receipts, position: { observedAtUnix, unresolved, ...basketPosition(id, current.legs.map((l, i) => ({ ...l, projection: projections[i]!, throughSlot: projections[i]!.throughSlot, observation: unresolved ? undefined : observations[i] }))) } };
  }
}
