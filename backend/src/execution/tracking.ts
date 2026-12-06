import { MAX_OUTCOMES, legIndexes, supportedOutcomeCount, validLegIndex } from "@paritypilot/domain";
import { createHash, randomUUID } from "node:crypto";
import { basketSaleQuote, type SaleSnapshot } from "./sale-quote.js";
import type { PrismaClient, TrackedBasketPlan } from "@prisma/client";
import { PublicKey, type VersionedTransaction } from "@solana/web3.js";
import { basketPosition, calculateStrategyPayouts, groupFingerprint, UNRESOLVED_WINNING_LEG, validTrackingBudget, commitmentFitsBudget, receiptMatchesManualPurchase, createManualBasket, manualBasketLegs, manualBasketStatus, outcomeRouteLegs, outcomeRouteOf, transitionManualBasket, type ManualBasket, type TrackedBasket, type TrackedBasketInspection, type TrackedBasketList, type WalletReceipt } from "@paritypilot/domain";
import { assertDevnetSendAllowed, prepareAtomicBasketExit, readQuoteGroup, ManualBuyPreviewBlocked, CompletionAtLoss, openReadClient, prepareAtomicManualBuy, prepareManualBuyBatch, recheckSignedBuy, prepareOutcomeExit, readFinalizedAbsence, readBasketNoBalances, readCommittedManualReceipt, readAtomicCommittedReceipts, readWalletOutcomeBalances, verifyAtomicBuyCommitment, verifyManualBuyCommitment, verifyPairExitCommitment, type AtomicApproval, type NetworkConfig } from "@paritypilot/protocol";
import type { CatalogService } from "../catalog/service.js";
import { CatalogRequestError } from "../catalog/service.js";
import { PortfolioLedger, walletReceiptPayload } from "../portfolio/service.js";
import { publishNotification } from "../notifications/service.js";
import type { HostedPolicy } from "./hosted-policy.js";
import { OPEN_ATTEMPT_STATES, RELEASED_ATTEMPT_STATES } from "./send-state.js";
import { compareAndSetBasket } from "./prisma-store.js";

type Strategy = "yes" | "no";
type Leg = { market: string; mint: string };
const bad = (message: string, status = 409): never => { throw new CatalogRequestError(message, status); };
export const uuid = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const reads = { open: openReadClient, receipt: readCommittedManualReceipt, atomicReceipts: readAtomicCommittedReceipts, balances: readWalletOutcomeBalances, commitment: verifyManualBuyCommitment, basketBalances: readBasketNoBalances };
type TrackingReads = Omit<typeof reads, "basketBalances" | "atomicReceipts"> & { basketBalances?: typeof readBasketNoBalances; atomicReceipts?: typeof readAtomicCommittedReceipts };

export class BasketTrackingService {
  constructor(private readonly db: PrismaClient, private readonly catalog: CatalogService, private readonly network: NetworkConfig, private readonly chain: TrackingReads = reads, private readonly saleSnapshot: SaleSnapshot = () => null) { assertDevnetSendAllowed(network); }
  private async owned(wallet: string, id: string) {
    const plan = await this.db.trackedBasketPlan.findFirst({ where: { id, wallet } });
    const row = plan && await this.db.manualBasket.findFirst({ where: { id, wallet } });
    if (!plan || !row) return bad("Basket not found.", 404);
    const basket = JSON.parse(row.state) as ManualBasket;
    const legs = JSON.parse(plan.legs) as Leg[];
    if (basket.wallet !== wallet || basket.id !== id || !supportedOutcomeCount(legs.length) || legs.length !== basket.legs.length || legs.some((l, i) => l.market !== basket.legs[i]?.address)) throw new Error("Stored basket identity mismatch");
    if (plan.strategy !== "yes" && plan.strategy !== "no") throw new Error("Invalid stored basket strategy");
    const targetLeg: number | null = validLegIndex(plan.targetLeg, legs.length) ? plan.targetLeg : null;
    if ((plan.targetLeg !== null) !== (targetLeg !== null)) throw new Error("Invalid stored outcome");
    return { plan, strategy: plan.strategy as Strategy, basket, legs, version: row.version, targetLeg };
  }
  private async eligible(groupAddress: string) {
    const group = await this.catalog.get(groupAddress);
    const decision = group && this.catalog.tradable(group, Math.floor(Date.now() / 1000));
    const audits = group && await this.catalog.approvals(groupAddress);
    if (!group || !decision || group.approvalStatus !== "approved" || !group.approvedFingerprint || decision.fingerprint !== group.approvedFingerprint || !audits?.some(a => a.newStatus === "approved" && a.fingerprint === group.approvedFingerprint && a.reviewEvidence)) return bad("A fresh group with reviewed rules and matching approval is required.");
    return group;
  }
  /**
   * Selling basket lots only reduces risk, so it needs a market that was reviewed for this
   * basket and is still trading, not a current approval. A suspension blocks new buys while
   * leaving holders a way out; every sale still gets a fresh simulation and output floor.
   */
  private async exitable(groupAddress: string, planFingerprint: string) {
    const group = await this.catalog.get(groupAddress);
    const observation = group?.observation;
    const audits = group && await this.catalog.approvals(groupAddress);
    if (!group || !observation || observation.resolved || Math.floor(Date.now() / 1000) >= observation.endUnix || this.catalog.health.tradingSuspended ||
        !audits?.some(a => a.newStatus === "approved" && a.fingerprint === planFingerprint && a.reviewEvidence)) {
      return bad("Recovery sales need a reviewed market that is still trading.");
    }
    return group;
  }
  async create(wallet: string, input: { requestId: string; groupAddress: string; budgetMicro: string; acknowledgeManualRisk: boolean; strategy?: Strategy; yesRiskReviewVersion?: number; targetLeg?: number; minWinPayoutMicro?: string }, browserScope?: string): Promise<TrackedBasket> {
    // Backing one outcome names the outcome, the side that sets the route, and the win payout that was shown.
    if (input.targetLeg !== undefined && (!input.strategy || !input.minWinPayoutMicro || !/^[1-9]\d{0,14}$/.test(input.minWinPayoutMicro))) return bad("Backing one outcome needs the route and the payout that was shown.", 400);
    if (input.targetLeg === undefined && input.minWinPayoutMicro !== undefined) return bad("Unsupported basket request.", 400);
    if (!uuid(input.requestId) || input.acknowledgeManualRisk !== true || !validTrackingBudget(input.budgetMicro)) return bad("Tracking requires a request ID, manual-risk acknowledgement and a budget up to 100 mUSDC.", 400);
    const existing = await this.db.trackedBasketPlan.findUnique({ where: { wallet_requestId: { wallet, requestId: input.requestId } } });
    if (existing) { if (existing.browserScope !== (browserScope ?? null)) return bad("Basket not found.", 404); this.sameCreation(existing, input); return this.get(wallet, existing.id); }
    const group = await this.eligible(input.groupAddress);
    const strategy = input.strategy ?? "no";
    if (strategy === "yes") {
      const reviews = await this.catalog.approvals(input.groupAddress);
      const currentReview = [...reviews].reverse().find(a => a.newStatus === "approved" && a.fingerprint === group.approvedFingerprint);
      if (input.yesRiskReviewVersion !== group.decisionVersion || currentReview?.reviewEvidence?.resolutionModel !== "exactly_one_yes_all_no_on_cancellation") {
        return bad("YES entry requires verified resolution rules and acknowledgement of the current cancellation risk.");
      }
    }
    const { client } = this.chain.open(this.network);
    const legs = group.observation!.legs.map(({ address: market }) => ({ market, mint: (strategy === "yes" ? client.yesMint(new PublicKey(market)) : client.noMint(new PublicKey(market))).toBase58() }));
    if (!supportedOutcomeCount(legs.length)) return bad("This market has an unsupported number of outcomes.");
    const id = randomUUID();
    const active = input.targetLeg === undefined ? legIndexes(legs.length) : outcomeRouteLegs(outcomeRouteOf(strategy), input.targetLeg, legs.length);
    const basket = transitionManualBasket(createManualBasket(id, wallet, legs.map(l => l.market), active), { type: "acknowledge" });
    // Stable request identity survives lost responses and duplicate browser clicks.
    const actualId = await this.db.$transaction(async tx => {
      const made = await tx.trackedBasketPlan.createMany({ data: [{ id, wallet, browserScope, requestId: input.requestId, groupAddress: group.groupAddress, fingerprint: group.approvedFingerprint!, budgetMicro: input.budgetMicro, strategy, yesRiskReviewVersion: strategy === "yes" ? group.decisionVersion : null, legs: JSON.stringify(legs), targetLeg: input.targetLeg ?? null, minWinPayoutMicro: input.minWinPayoutMicro ?? null }], skipDuplicates: true });
      if (!made.count) {
        const old = await tx.trackedBasketPlan.findUniqueOrThrow({ where: { wallet_requestId: { wallet, requestId: input.requestId } } });
        if (old.browserScope !== (browserScope ?? null)) return bad("Basket not found.", 404);
        this.sameCreation(old, input); return old.id;
      }
      await tx.manualBasket.create({ data: { id, wallet, version: 0, state: JSON.stringify(basket) } });
      return id;
    });
    return this.get(wallet, actualId);
  }
  private sameCreation(plan: TrackedBasketPlan, input: { groupAddress: string; budgetMicro: string; strategy?: Strategy; yesRiskReviewVersion?: number; targetLeg?: number; minWinPayoutMicro?: string }) {
    if (plan.targetLeg !== (input.targetLeg ?? null) || plan.minWinPayoutMicro !== (input.minWinPayoutMicro ?? null) || plan.groupAddress !== input.groupAddress || plan.budgetMicro !== input.budgetMicro || plan.strategy !== (input.strategy ?? "no") || plan.yesRiskReviewVersion !== (input.yesRiskReviewVersion ?? null)) bad("Request ID was used for a different plan.");
  }
  async browserOwns(wallet: string, id: string, browserScope: string) {
    return !!await this.db.trackedBasketPlan.findFirst({ where: { id, wallet, browserScope }, select: { id: true } });
  }
  async list(wallet: string, browserScope?: string): Promise<TrackedBasketList> {
    const plans = await this.db.trackedBasketPlan.findMany({ where: { wallet, browserScope }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 26 });
    return { wallet, baskets: await Promise.all(plans.slice(0, 25).map(p => this.get(wallet, p.id))), truncated: plans.length > 25, executionEnabled: false };
  }
  async get(wallet: string, id: string): Promise<TrackedBasket> {
    const { plan, basket, version, targetLeg } = await this.owned(wallet, id);
    const attempts = await this.db.trackedExecutionAttempt.findMany({ where: { wallet, basketId: id }, orderBy: [{ leg: "asc" }, { createdAt: "desc" }, { id: "desc" }], select: { id: true, leg: true, signature: true, state: true, kind: true } });
    const atomicAttempts = await this.db.atomicExecutionAttempt.findMany({ where: { wallet, basketId: id, state: { not: "reconciled" } }, include: { effects: true } });
    for (const atomic of atomicAttempts) for (const effect of atomic.effects) attempts.push({ id: `${atomic.id}:${effect.leg}`, leg: effect.leg, signature: atomic.signature, state: atomic.state, kind: atomic.selling ? "reduce" : "buy" });
    attempts.sort((a, b) => a.leg - b.leg || b.id.localeCompare(a.id));
    const failed = basket.legs.some(leg => leg.status === "failed");
    const legacyReservation = failed && await this.db.manualExecutionReservation.findFirst({ where: { basketId: id } });
    const atomicPending = atomicAttempts.some(attempt => ["broadcasting", "submitted", "unknown"].includes(attempt.state));
    const recovery = atomicPending ? "Reconcile the recorded atomic signature before approving another trade."
      : legacyReservation ? "Reconcile the prior failure before starting another basket for this market."
      : failed ? "The previous attempt failed. Review current exposure before creating a new basket."
      : basket.legs.some(leg => ["submitted", "unknown", "confirmed"].includes(leg.status)) ? "Reconcile the recorded signature before approving another leg."
      : basket.legs.some(leg => leg.status === "reconciled") ? "Review current exposure before authorizing another leg."
      : "No leg has settled yet.";
    return { id, wallet, groupAddress: plan.groupAddress, budgetMicro: plan.budgetMicro, strategy: plan.strategy as Strategy, targetLeg, version, basket,
      status: atomicPending ? "pending" : manualBasketStatus(basket), attempts, executionEnabled: false, recovery };
  }
  async previewFirstLeg(wallet: string, id: string, version: number) {
    return (await this.prepareFirstLeg(wallet, id, version)).preview;
  }
  async prepareAtomic(wallet:string,id:string,version:number, approval?: AtomicApproval){
    const current=await this.owned(wallet,id);if(current.version!==version||current.basket.stopped||current.basket.legs.some(leg=>leg.status!=="ready"))return bad("Atomic entry requires an unchanged basket with no completed legs.");
    const group=await this.eligible(current.plan.groupAddress);if(group.approvedFingerprint!==current.plan.fingerprint || (current.strategy === "yes" && current.plan.yesRiskReviewVersion !== group.decisionVersion))return bad("Basket approval changed. Review the current rules again.");
    const held=await this.db.manualExecutionReservation.findMany({where:{wallet,market:{in:current.legs.map(leg=>leg.market)}}});if(held.length)return bad("A basket market is reserved by another action.");
    const {client}=this.chain.open(this.network,3_000);
    const prepared=await prepareAtomicManualBuy({client,network:this.network,wallet:new PublicKey(wallet),groupAddress:new PublicKey(current.plan.groupAddress),markets:current.legs.map(leg=>new PublicKey(leg.market)) as [PublicKey,PublicKey,PublicKey],fingerprint:current.plan.fingerprint,source:group.source,strategy:current.strategy,budgetMicro:BigInt(current.plan.budgetMicro)}, approval).catch(error=>{
      if(error instanceof ManualBuyPreviewBlocked)return bad(error.message);
      return bad("Could not verify the complete atomic simulation. Refresh and try again.",503);
    });
    const latest=await this.owned(wallet,id),approved=await this.eligible(current.plan.groupAddress);
    if(latest.version!==version||approved.decisionVersion!==group.decisionVersion||Date.now()>=prepared.preview.expiresAtMs)return bad("Basket, market review, or quote changed during atomic preparation.");
    return {...prepared,version,decisionVersion:group.decisionVersion,source:group.source};
  }
  /** Internal orchestration seam. HTTP only exposes the preview. */
  async prepareFirstLeg(wallet: string, id: string, version: number) {
    return this.prepareLeg(wallet, id, version, 0);
  }
  async previewSecondLeg(wallet: string, id: string, version: number) {
    return (await this.prepareLeg(wallet, id, version, 1)).preview;
  }
  async prepareLeg(wallet: string, id: string, version: number, legIndex: number, acceptLockedLoss = false) {
    return (await this.prepareLegs(wallet, id, version, legIndex, 1, acceptLockedLoss))[0]!;
  }
  /**
   * Prepares the next `count` buys from one read of the chain, for a wallet that signs them in one prompt.
   * The first is the buy `prepareLeg` would prepare; the rest follow it in the basket's order.
   */
  async prepareLegs(wallet: string, id: string, version: number, legIndex: number, count: number, acceptLockedLoss = false) {
    const current = await this.owned(wallet, id);
    if (current.version !== version || current.basket.stopped || !current.basket.acknowledged ||
      current.basket.legs.some((leg, i) => leg.status !== "skipped" && leg.status !== (i < legIndex ? "reconciled" : "ready")) || !validLegIndex(legIndex, current.basket.legs.length) || current.basket.legs[legIndex]!.status === "skipped") {
      return bad("Preview requires an unchanged acknowledged basket with reconciled prior legs and no pending attempt.");
    }
    const group = await this.eligible(current.plan.groupAddress);
    if (group.approvedFingerprint !== current.plan.fingerprint || (current.strategy === "yes" && current.plan.yesRiskReviewVersion !== group.decisionVersion)) return bad("Basket approval changed. Review the current rules again.");
    const assertUnreserved = async () => {
      const reserved = await this.db.manualExecutionReservation.findFirst({
        where: { wallet, OR: [{ basketId: id }, { market: { in: current.legs.map(leg => leg.market) } }] },
      });
      if (reserved) return bad("A conflicting wallet market has an unresolved attempt.");
    };
    await assertUnreserved();
    const outcomePlan = current.targetLeg !== null;
    const reconciledLegs = outcomePlan ? [] : await Promise.all(legIndexes(legIndex).map(leg => this.reconciledLeg(wallet, id, leg)));
    const outcome = current.targetLeg === null ? undefined : {
      target: current.targetLeg,
      held: await Promise.all(manualBasketLegs(current.basket).filter(leg => leg < legIndex).map(async leg => ({ leg, ...await this.reconciledLeg(wallet, id, leg) }))),
      minWinPayoutMicro: current.plan.minWinPayoutMicro ? BigInt(current.plan.minWinPayoutMicro) : null,
    };
    const { client } = this.chain.open(this.network);
    const prepared = await prepareManualBuyBatch({
      client, network: this.network, wallet: new PublicKey(wallet), groupAddress: new PublicKey(current.plan.groupAddress),
      markets: current.legs.map(leg => new PublicKey(leg.market)),
      fingerprint: current.plan.fingerprint, source: group.source, strategy: current.strategy, budgetMicro: BigInt(current.plan.budgetMicro), reconciledLegs, outcome,
      acceptLockedLoss: !outcomePlan && legIndex > 0 && acceptLockedLoss,
    }, count).catch(error => {
      if (error instanceof CompletionAtLoss) {
        throw new CatalogRequestError(error.message, 409, { code: "completion_at_loss", lockedLossMicro: error.lockedLossMicro.toString(), worstIfStoppedMicro: error.worstIfStoppedMicro.toString() });
      }
      if (error instanceof ManualBuyPreviewBlocked) return bad(error.message);
      return bad("Devnet could not verify the leg simulation. Try again with fresh state.", 503);
    });
    const [latest, currentGroup] = await Promise.all([this.owned(wallet, id), this.eligible(current.plan.groupAddress), assertUnreserved()]);
    if (latest.version !== version || currentGroup.decisionVersion !== group.decisionVersion || currentGroup.approvedFingerprint !== group.approvedFingerprint || currentGroup.source !== group.source ||
      prepared[0]?.preview.legIndex !== legIndex || prepared.some(({ preview }) => preview.outputMint !== current.legs[preview.legIndex]?.mint || Date.now() >= preview.expiresAtMs)) return bad("Basket state, approval or quote changed during simulation.");
    return prepared.map(({ preview, transaction, lastValidBlockHeight, blockhashContextSlot }) =>
      ({ preview: { id, version, executionEnabled: false, ...preview }, transaction, lastValidBlockHeight, blockhashContextSlot, source: group.source, decisionVersion: group.decisionVersion }));
  }
  /**
   * A buy signed in a batch is sent after the buys before it. This checks it again at that moment: the basket
   * is where the batch expected it to be, the earlier buys are confirmed and still held, the market review is
   * unchanged, and the signed transaction still executes at the current price.
   */
  async recheckSignedLeg(wallet: string, id: string, legIndex: number, transaction: VersionedTransaction) {
    const current = await this.owned(wallet, id);
    if (current.basket.stopped || !current.basket.acknowledged || !validLegIndex(legIndex, current.basket.legs.length) || current.basket.legs[legIndex]!.status === "skipped" ||
      current.basket.legs.some((leg, i) => leg.status !== "skipped" && leg.status !== (i < legIndex ? "reconciled" : "ready"))) {
      return bad("The buys before this one are not all confirmed, or the basket changed. Approve the remaining buys again.");
    }
    const group = await this.eligible(current.plan.groupAddress);
    if (group.approvedFingerprint !== current.plan.fingerprint || (current.strategy === "yes" && current.plan.yesRiskReviewVersion !== group.decisionVersion)) return bad("Basket approval changed. Review the current rules again.");
    if (await this.db.manualExecutionReservation.findFirst({ where: { wallet, OR: [{ basketId: id }, { market: { in: current.legs.map(leg => leg.market) } }] } })) {
      return bad("A conflicting wallet market has an unresolved attempt.");
    }
    const held = await Promise.all(manualBasketLegs(current.basket).filter(leg => leg < legIndex).map(async leg => ({ leg, walletNo: (await this.reconciledLeg(wallet, id, leg)).walletNo })));
    const { client } = this.chain.open(this.network);
    const { slot } = await recheckSignedBuy({
      client, network: this.network, wallet: new PublicKey(wallet), groupAddress: new PublicKey(current.plan.groupAddress),
      markets: current.legs.map(leg => new PublicKey(leg.market)), fingerprint: current.plan.fingerprint, source: group.source,
      strategy: current.strategy, transaction, held,
    }).catch(error => bad(error instanceof ManualBuyPreviewBlocked ? error.message : "Devnet could not check this buy again. Approve the remaining buys again.", error instanceof ManualBuyPreviewBlocked ? 409 : 503));
    return { version: current.version, decisionVersion: group.decisionVersion, slot };
  }
  private async reconciledLeg(wallet: string, basketId: string, leg: number) {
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
  private async reductionTarget(wallet: string, basketId: string, version: number, index: number) {
    const current = await this.owned(wallet, basketId);
    // Any confirmed holding can be sold back on its own; selling part of a complete basket ends its protection.
    if (current.version !== version || current.basket.legs[index].status !== "reconciled") return bad("Selling needs a current basket with a confirmed buy on this outcome.");
    const group = await this.exitable(current.plan.groupAddress, current.plan.fingerprint);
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

  async estimateExit(wallet: string, id: string, version: number) {
    const { preview } = await this.prepareExit(wallet, id, version);
    return { ...preview, id, version, wallet, executionEnabled: false as const };
  }

  async prepareExit(wallet: string, id: string, version: number, approval?: AtomicApproval) {
    const current = await this.owned(wallet, id);
    if (current.version !== version || current.basket.stopped || current.basket.legs.some(leg => leg.status !== "reconciled")) {
      return bad("A current completed basket is required.");
    }
    const group = await this.exitable(current.plan.groupAddress, current.plan.fingerprint);
    const ensureUnreserved = async () => {
      if (await this.db.manualExecutionReservation.findFirst({ where: { wallet, market: { in: current.legs.map(leg => leg.market) } } })) {
        return bad("Reconcile pending transactions before estimating an exit.");
      }
    };
    await ensureUnreserved();
    const targets = await this.exitQuantities(this.db, wallet, id, current.legs);
    const { client } = this.chain.open(this.network, 3_000);
    const prepared = await prepareAtomicBasketExit({
      client, network: this.network, wallet: new PublicKey(wallet), groupAddress: new PublicKey(current.plan.groupAddress),
      markets: current.legs.map(leg => new PublicKey(leg.market)) as [PublicKey, PublicKey, PublicKey],
      fingerprint: current.plan.fingerprint, source: group.source, strategy: current.strategy, budgetMicro: BigInt(current.plan.budgetMicro),
    }, targets, approval).catch(error => {
      if (error instanceof ManualBuyPreviewBlocked) return bad(error.message);
      return bad("A combined exit could not be simulated. Check liquidity and wallet balances and try again.", 503);
    });
    const estimate = prepared.preview;
    await ensureUnreserved();
    const latest = await this.exitable(current.plan.groupAddress, current.plan.fingerprint);
    if (latest.decisionVersion !== group.decisionVersion || Date.now() >= estimate.expiresAtMs || (await this.owned(wallet, id)).version !== version) {
      return bad("The basket or quote changed. Request a fresh exit estimate.");
    }
    const settlement = calculateStrategyPayouts(current.legs.map((leg, i) => ({
      market: leg.market,
      yesTokens: current.strategy === "yes" ? targets[i]!.sell : null,
      noTokens: current.strategy === "no" ? targets[i]!.sell : null,
    })), current.strategy);
    const review = [...await this.catalog.approvals(current.plan.groupAddress)].reverse()
      .find(event => event.newStatus === "approved" && event.fingerprint === current.plan.fingerprint);
    const cancellation = review?.reviewEvidence?.resolutionModel === "exactly_one_yes_all_no_on_cancellation"
      ? (current.strategy === "yes" ? 0n : targets.reduce((sum, target) => sum + target.sell, 0n)).toString()
      : null;
    return { ...prepared, version, decisionVersion: group.decisionVersion, source: group.source, preview: {
      ...prepared.preview, minimumIfHeldMicro: settlement.lowestPayoutMicro?.toString() ?? null, cancelledIfHeldMicro: cancellation,
    } };
  }

  private async exitQuantities(db: ConstructorParameters<typeof PortfolioLedger>[0], wallet: string, id: string, legs: readonly Leg[]) {
    const ledger = new PortfolioLedger(db, this.network.collateralMint);
    return Promise.all(legs.map(async leg => {
      const projection = await ledger.read(wallet, leg.market);
      if (projection.issues.length > 0) return bad("Wallet history has unresolved gaps.");
      const lots = projection.lots.filter(lot => lot.mint === leg.mint);
      const owned = lots.filter(lot => lot.basketId === id);
      if (!owned.length || lots.slice(0, owned.length).some(lot => lot.basketId !== id)) {
        return bad("Every outcome must be sellable from this basket without consuming another basket's lots.");
      }
      return {
        sell: owned.reduce((sum, lot) => sum + lot.quantity.amount, 0n),
        wallet: lots.reduce((sum, lot) => sum + lot.quantity.amount, 0n),
      };
    }));
  }

  async prepareReduction(wallet: string, id: string, version: number, leg: number, route: "sale" | "redeem" = "sale") {
    const target = await this.reductionTarget(wallet, id, version, leg);
    const { client } = this.chain.open(this.network, 3_000);
    const prepared = await prepareOutcomeExit(client, this.network, new PublicKey(wallet), new PublicKey(target.leg.market),
      new PublicKey(target.leg.mint), { quantity: target.quantity, observedWalletQuantity: target.walletQuantity, group: new PublicKey(target.group.groupAddress) }, route)
      .catch(() => bad("Could not verify a fresh recovery simulation. Refresh and try again."));
    const { preview, ...details } = prepared;
    const minimum = BigInt(preview.minimumOutputMicro);
    return { ...details, decisionVersion: target.group.decisionVersion, preview: {
      ...preview, id, version, legIndex: leg, wallet, groupAddress: target.group.groupAddress, marketAddress: target.leg.market,
      creatorAuthority: details.creatorAuthority, expiresAtMs: details.expiresAtMs, estimatedMinimumResultMicro: target.cost === null ? null : (minimum - target.cost).toString(),
    } };
  }

  async recordSignedReduction(input: { wallet: string; basketId: string; version: number; id: string; leg: number;
    quoteId: string; message: Uint8Array; signature: string; inputMicro: string; minimumMicro: string;
    validity: { blockhash: string; blockhashContextSlot: number; lastValidBlockHeight: number }; route?: "sale" | "redeem" }) {
    const target = await this.reductionTarget(input.wallet, input.basketId, input.version, input.leg);
    const { client } = this.chain.open(this.network);
    const holdsYes = target.leg.mint === client.yesMint(new PublicKey(target.leg.market)).toBase58();
    // The fee-free exit is one free swap and one pair redemption; a sale is one swap to collateral.
    const commitment = input.route === "redeem" ? verifyPairExitCommitment({ client, network: this.network, wallet: input.wallet, market: target.leg.market,
      message: input.message, signature: input.signature, inputMicro: input.inputMicro, minimumMicro: input.minimumMicro, side: holdsYes ? "yes" : "no" }) : this.chain.commitment({ client, network: this.network, wallet: input.wallet, market: target.leg.market,
      message: input.message, signature: input.signature, inputMicro: input.inputMicro, minimumMicro: input.minimumMicro, direction: target.leg.mint === client.yesMint(new PublicKey(target.leg.market)).toBase58() ? "yesToUsdc" : "noToUsdc" });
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

  async saveAtomicPreparation(input: { id: string; wallet: string; basketId: string; groupAddress: string; market: string; decisionVersion: number; expiresAt: Date; messageHash: string; details: string; selling?: boolean }) {
    const { selling, ...data } = input;
    await this.db.hostedPreparation.create({ data: { ...data, action: selling ? "atomic_exit" : "atomic", leg: -1 } });
  }

  async atomicPreparation(id: string, wallet: string, basketId: string, messageHash: string) {
    return this.db.hostedPreparation.findFirst({ where: { id, wallet, basketId, messageHash, action: { in: ["atomic", "atomic_exit"] }, expiresAt: { gt: new Date() } } });
  }

  async recordedAtomicSubmission(wallet: string, basketId: string, id: string, signature: string, messageHash: string) {
    const prior = await this.db.atomicExecutionAttempt.findUnique({ where: { id } });
    if (!prior) return null;
    if (prior.wallet !== wallet || prior.basketId !== basketId || prior.signature !== signature || prior.messageHash !== messageHash) {
      return bad("Atomic attempt identity was reused.");
    }
    return { signature, status: prior.state === "submitted" || prior.state === "reconciled" ? "submitted" as const : "reconcile_required" as const };
  }

  /** Atomically reserve all basket markets and persist one-signature, three-leg provenance before RPC dispatch. */
  async recordAtomicAttempt(input:{wallet:string;basketId:string;version:number;decisionVersion:number;id:string;signature:string;messageHash:string;quoteId:string;effects:[{leg:0;inputMicro:string;minimumMicro:string},{leg:1;inputMicro:string;minimumMicro:string},{leg:2;inputMicro:string;minimumMicro:string}];validity:{blockhash:string;blockhashContextSlot:number;lastValidBlockHeight:number;expiresAt:Date};hosted?: HostedPolicy; selling?: boolean; dispatchByMs?: number}){
    if(!uuid(input.id)||!input.signature||!/^[a-f0-9]{64}$/.test(input.messageHash)||!/^[a-f0-9]{64}$/.test(input.quoteId))return bad("Invalid atomic attempt identity.",400);
    const current=await this.owned(input.wallet,input.basketId);
    const selling = input.selling === true;
    const prior=await this.db.atomicExecutionAttempt.findUnique({where:{id:input.id},include:{effects:true}});
    if(prior){if(prior.selling!==selling||prior.wallet!==input.wallet||prior.basketId!==input.basketId||prior.signature!==input.signature||prior.messageHash!==input.messageHash||prior.quoteId!==input.quoteId||prior.decisionVersion!==input.decisionVersion||prior.effects.length!==3||prior.effects.some((effect,index)=>effect.leg!==index||effect.inputMicro!==input.effects[index]!.inputMicro||effect.minimumMicro!==input.effects[index]!.minimumMicro))return bad("Atomic attempt identity was reused.");return {id:prior.id,state:"existing" as const};}
    if(current.version!==input.version||current.basket.stopped||current.basket.legs.some(leg=>leg.status!==(selling ? "reconciled" : "ready")))return bad("Basket state does not support this atomic action.");
    const group = selling ? await this.exitable(current.plan.groupAddress, current.plan.fingerprint) : await this.eligible(current.plan.groupAddress);
    if (!selling && group.approvedFingerprint !== current.plan.fingerprint) return bad("Basket approval changed.");
    const totals=input.effects.reduce((sum,effect)=>sum+BigInt(effect.inputMicro),0n);
    if((!selling && totals>BigInt(current.plan.budgetMicro))||input.effects.some(effect=>!/^\d+$/.test(effect.inputMicro)||!/^\d+$/.test(effect.minimumMicro)||BigInt(effect.inputMicro)<=0n||BigInt(effect.minimumMicro)<=0n))return bad("Atomic leg limits exceed the basket budget or are invalid.");
    await this.db.$transaction(async tx=>{
      await tx.$queryRaw<Array<{ locked: string }>>`SELECT pg_advisory_xact_lock(hashtext(${input.signature}))::text AS locked`;
      const [locked]=await tx.$queryRaw<Array<{version:number;state:string}>>`SELECT "version","state" FROM "ManualBasket" WHERE "id"=${input.basketId} FOR UPDATE`;
      if(locked?.version!==input.version||JSON.parse(locked.state).stopped)return bad("Basket changed before atomic reservation.");
      const [review]=await tx.$queryRaw<Array<{source:string;approvalStatus:string;decisionVersion:number;approvedFingerprint:string|null}>>`SELECT "source","approvalStatus","decisionVersion","approvedFingerprint" FROM "CatalogGroup" WHERE "groupAddress"=${current.plan.groupAddress} FOR UPDATE`;
      if(!review||review.approvalStatus!=="approved"||review.decisionVersion!==input.decisionVersion||review.approvedFingerprint!==current.plan.fingerprint)return bad("Atomic market approval changed before reservation.");
      if(await tx.atomicExecutionAttempt.findUnique({where:{id:input.id}}))return bad("Atomic attempt identity already exists.");
      if(await tx.trackedExecutionAttempt.count({where:{signature:input.signature}})||await tx.atomicExecutionAttempt.findUnique({where:{signature:input.signature}}))return bad("Transaction signature is already bound to another attempt.");
      if (input.hosted) {
        if (!await input.hosted.lockAtomic(tx, current.plan.groupAddress, input.decisionVersion, current.plan.fingerprint, selling)) return bad("Atomic execution policy changed.");
        const consumed = await tx.hostedPreparation.deleteMany({ where: { id: input.id, action: selling ? "atomic_exit" : "atomic", wallet: input.wallet,
          basketId: input.basketId, messageHash: input.messageHash, decisionVersion: input.decisionVersion, expiresAt: { gt: new Date() } } });
        if (consumed.count !== 1) return bad("Atomic preparation expired or was consumed.");
      }
      const markets=current.legs.map(leg=>leg.market);
      const claims=await tx.trackedClaimAttempt.count({where:{wallet:input.wallet,market:{in:markets},state:{in:OPEN_ATTEMPT_STATES}}});
      if(claims)return bad("A claim is awaiting reconciliation for this wallet and market.");
      const held=await tx.manualExecutionReservation.createMany({data:markets.map(market=>({wallet:input.wallet,market,basketId:input.basketId,attemptId:input.id})),skipDuplicates:true});
      if(held.count!==3){await tx.manualExecutionReservation.deleteMany({where:{wallet:input.wallet,attemptId:input.id}});return bad("One or more wallet markets are reserved by another action.");}
      if (selling) {
        const targets = await this.exitQuantities(tx, input.wallet, input.basketId, current.legs);
        if (targets.some((target, i) => target.sell !== BigInt(input.effects[i]!.inputMicro))) {
          return bad("FIFO quantities changed after the exit was prepared.");
        }
      }
      if (input.dispatchByMs !== undefined && Date.now() >= input.dispatchByMs) return bad("Atomic dispatch quote expired.");
      await tx.atomicExecutionAttempt.create({data:{id:input.id,basketId:input.basketId,wallet:input.wallet,signature:input.signature,messageHash:input.messageHash,quoteId:input.quoteId,decisionVersion:input.decisionVersion,selling,state:input.hosted ? "broadcasting" : "prepared_unsent",...input.validity,effects:{create:input.effects.map((effect,index)=>({id:randomUUID(),leg:index,market:markets[index]!,mint:current.legs[index]!.mint,inputMicro:effect.inputMicro,minimumMicro:effect.minimumMicro}))}}});
    });
    return {id:input.id,state:input.hosted ? "broadcasting" as const : "prepared_unsent" as const};
  }
  async beginAtomicBroadcast(id:string,hosted?:HostedPolicy){return this.db.$transaction(async tx=>{
    const attempt=await tx.atomicExecutionAttempt.findUnique({where:{id},include:{effects:true}});
    if(!attempt||attempt.state!=="prepared_unsent")return false;
    const plan=await tx.trackedBasketPlan.findUnique({where:{id:attempt.basketId}});
    const reviewOk=!!plan&&(!hosted||await hosted.lockAtomic(tx,plan.groupAddress,attempt.decisionVersion,plan.fingerprint));
    const [basket]=await tx.$queryRaw<Array<{state:string}>>`SELECT "state" FROM "ManualBasket" WHERE "id"=${attempt.basketId} FOR UPDATE`;
    const held=await tx.manualExecutionReservation.count({where:{wallet:attempt.wallet,attemptId:id}});
    if(!reviewOk||!basket||JSON.parse(basket.state).stopped||attempt.effects.length!==3||held!==3){
      await tx.atomicExecutionAttempt.updateMany({where:{id,state:"prepared_unsent"},data:{state:"rejected_unsent"}});
      await tx.manualExecutionReservation.deleteMany({where:{wallet:attempt.wallet,attemptId:id}});
      return false;
    }
    const updated=await tx.atomicExecutionAttempt.updateMany({where:{id,state:"prepared_unsent"},data:{state:"broadcasting"}});return updated.count===1;
  });}
  async noteAtomicSubmitted(id:string){await this.db.atomicExecutionAttempt.updateMany({where:{id,state:"broadcasting"},data:{state:"submitted"}});}

  /** Internal commitment and reservation boundary. Call before broadcasting exact, verified bytes. */
  async recordSignedAttempt(input: { wallet: string; basketId: string; version: number; id: string; leg: number; quoteId: string; message: Uint8Array; signature: string; inputMicro: string; minimumMicro: string; validity?: { blockhash: string; blockhashContextSlot: number; lastValidBlockHeight: number } }) {
    if (!uuid(input.id) || !input.quoteId || !validLegIndex(input.leg, MAX_OUTCOMES)) return bad("Invalid attempt identity.", 400);
    const current = await this.owned(input.wallet, input.basketId);
    const { client } = this.chain.open(this.network);
    // Commitment validation does not enable signing or substitute for fresh quote/simulation checks.
    const commitment = this.chain.commitment({ client, network: this.network, wallet: input.wallet, market: current.legs[input.leg].market, message: input.message, signature: input.signature, inputMicro: input.inputMicro, minimumMicro: input.minimumMicro, direction: current.strategy === "yes" ? "usdcToYes" : "usdcToNo" });
    if (commitment.mint !== current.legs[input.leg].mint) return bad("Plan mint differs from signed transaction.");
    const existing = await this.db.trackedExecutionAttempt.findUnique({ where: { id: input.id } });
    if (existing) {
      if (existing.wallet !== input.wallet || existing.basketId !== input.basketId || existing.leg !== input.leg || existing.messageHash !== commitment.messageHash || existing.signature !== input.signature || existing.quoteId !== input.quoteId || existing.inputMicro !== input.inputMicro || existing.minimumMicro !== input.minimumMicro) return bad("Attempt identity was reused.");
      return this.get(input.wallet, input.basketId);
    }
    if (current.version !== input.version) return bad("Basket changed; reload before recording.");
    const group = await this.eligible(current.plan.groupAddress);
    if (group.approvedFingerprint !== current.plan.fingerprint || (current.strategy === "yes" && current.plan.yesRiskReviewVersion !== group.decisionVersion)) return bad("Basket approval changed.");
    let next = transitionManualBasket(current.basket, { type: "prepare", leg: input.leg, wallet: input.wallet, attemptId: input.id, quoteId: input.quoteId });
    next = transitionManualBasket(next, { type: "unknown", leg: input.leg, attemptId: input.id, signature: input.signature });
    await this.db.$transaction(async tx => {
      await tx.$queryRaw<Array<{ locked: string }>>`SELECT pg_advisory_xact_lock(hashtext(${input.signature}))::text AS locked`;
      const [locked] = await tx.$queryRaw<Array<{ version: number }>>`
        SELECT "version" FROM "ManualBasket" WHERE "id" = ${input.basketId} FOR UPDATE`;
      if (locked?.version !== input.version) return bad("Basket version changed.");
      if (await tx.trackedExecutionAttempt.count({ where: { signature: input.signature } }) || await tx.atomicExecutionAttempt.findUnique({ where: { signature: input.signature } })) return bad("Transaction signature is already bound to another attempt.");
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
    const atomic = await this.db.atomicExecutionAttempt.findFirst({ where: { wallet, basketId: id, state: { in: ["broadcasting", "submitted", "unknown"] } }, include: { effects: true } });
    if (atomic) return this.reconcileAtomic(current, atomic);
    const legacyFailure = current.basket.legs.find(leg => leg.status === "failed");
    const reservation = legacyFailure && await this.db.manualExecutionReservation.findFirst({ where: { basketId: id } });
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
          basket = transitionManualBasket(basket, { type: "retry_ready", leg: attempt.leg as number, attemptId: attempt.id, signature: attempt.signature });
        }
        await tx.manualExecutionReservation.deleteMany({ where: { wallet, market: attempt.market, attemptId: attempt.id } });
      }
      else if (state === "reconciled" && receipt?.trade) {
        basket = transitionManualBasket(basket, { type: "confirmed", leg: attempt.leg as number, attemptId: attempt.id, signature: attempt.signature });
        basket = transitionManualBasket(basket, { type: "reconciled", leg: attempt.leg as number, attemptId: attempt.id, signature: attempt.signature, acquiredMicro: receipt.trade.quantityMicro });
      } else if (basket.legs[attempt.leg]?.status === "submitted") basket = transitionManualBasket(basket, { type: "unknown", leg: attempt.leg as number, attemptId: attempt.id, signature: attempt.signature });
      if (!await compareAndSetBasket(tx, current.version, basket)) return bad("Basket changed during reconciliation; reload.");
      const released = RELEASED_ATTEMPT_STATES.includes(state);
      await publishNotification(tx, {
        wallet: current.plan.browserScope ? `browser:${current.plan.browserScope}` : wallet, eventKey: `attempt:${attempt.id}:${state}`,
        kind: state === "reconciled" ? "trade_confirmed" : released ? "execution_failed" : "execution_unknown",
        severity: state === "reconciled" ? "info" : "critical",
        title: state === "reconciled" ? attempt.kind === "reduce" ? "Recovery sale reconciled" : "Trade reconciled" : released ? "Trade attempt closed" : "Transaction needs reconciliation",
        message: state === "reconciled" ? attempt.kind === "reduce" ? "The finalized receipt matched the approved exposure reduction." : "The finalized receipt matched the recorded basket leg."
          : released ? "No purchase settled. Review current exposure and fresh terms before approving another leg."
          : "Review the recorded signature before further action.",
        href: `/basket/${id}`,
      });
      if (basket.legs.some(l => l.status === "reconciled") && manualBasketStatus(basket) !== "complete") await publishNotification(tx, { wallet: current.plan.browserScope ? `browser:${current.plan.browserScope}` : wallet, eventKey: `basket:${id}:partial:${attempt.id}`, kind: "basket_incomplete", severity: "critical", title: "Incomplete basket observed", message: "Only some leg acquisitions were reconciled at this point. Review current exposure before another action.", href: `/basket/${id}` });
    });
    return this.inspect(wallet, id);
  }

  private async reconcileAtomic(current: Awaited<ReturnType<BasketTrackingService["owned"]>>, attempt: { id: string; wallet: string; basketId: string; signature: string; messageHash: string; state: string; selling: boolean; blockhash: string | null; blockhashContextSlot: number | null; lastValidBlockHeight: number | null; effects: Array<{ leg: number; market: string; mint: string; inputMicro: string; minimumMicro: string }> }) {
    let receipts: WalletReceipt[] | null = null;
    let absence: Awaited<ReturnType<typeof readFinalizedAbsence>> = null;
    try {
      const { client, connection } = this.chain.open(this.network, 3_000);
      receipts = await (this.chain.atomicReceipts ?? readAtomicCommittedReceipts)({ client, network: this.network, wallet: new PublicKey(attempt.wallet),
        markets: current.legs.map(leg => new PublicKey(leg.market)) as [PublicKey, PublicKey, PublicKey], signature: attempt.signature, messageHash: attempt.messageHash, strategy: current.strategy, selling: attempt.selling });
      if (!receipts && attempt.blockhash && attempt.blockhashContextSlot !== null && attempt.lastValidBlockHeight !== null) {
        absence = await readFinalizedAbsence(connection, this.network, attempt);
      }
      const effects = [...attempt.effects].sort((a, b) => a.leg - b.leg);
      const failed = receipts?.every(receipt => receipt.outcome === "failed" && receipt.trade === null && receipt.balances.every(balance => balance.preMicro === balance.postMicro));
      if (receipts && (receipts.length !== 3 || effects.length !== 3 ||
          receipts.some((receipt, index) => {
            const effect = effects[index]!;
            if (receipt.wallet !== attempt.wallet || receipt.signature !== attempt.signature || receipt.market !== effect.market) return true;
            if (failed) return receipt.outcome !== "failed";
            const trade = receipt.trade;
            if (receipt.outcome !== "success" || trade?.mint !== effect.mint) return true;
            return attempt.selling
              ? trade.kind !== "sell" || trade.quantityMicro !== effect.inputMicro || BigInt(trade.collateralMicro) < BigInt(effect.minimumMicro)
              : trade.kind !== "buy" || trade.collateralMicro !== effect.inputMicro || BigInt(trade.quantityMicro) < BigInt(effect.minimumMicro);
          }))) throw new Error("Atomic receipt does not match all committed leg effects");
    } catch { receipts = null; }
    if (!receipts && absence) {
      await this.db.$transaction(async tx => {
        const released = await tx.atomicExecutionAttempt.updateMany({
          where: { id: attempt.id, state: { in: ["broadcasting", "submitted", "unknown"] } },
          data: { state: "expired_absent" },
        });
        if (released.count) await tx.manualExecutionReservation.deleteMany({ where: { wallet: attempt.wallet, attemptId: attempt.id } });
      });
    }
    if (!receipts) return this.inspect(attempt.wallet, attempt.basketId);
    const { createHash } = await import("node:crypto");
    await this.db.$transaction(async tx => {
      const [locked] = await tx.$queryRaw<Array<{ version: number; state: string }>>`SELECT "version","state" FROM "ManualBasket" WHERE "id"=${attempt.basketId} FOR UPDATE`;
      if (locked?.version !== current.version || attempt.state === "reconciled") return;
      const stillOpen = await tx.atomicExecutionAttempt.findUnique({ where: { id: attempt.id }, include: { effects: true } });
      if (!stillOpen || !["broadcasting", "submitted", "unknown"].includes(stillOpen.state)) return;
      const ledger = new PortfolioLedger(tx, this.network.collateralMint);
      let basket = JSON.parse(locked.state) as ManualBasket;
      if (receipts!.every(receipt => receipt.outcome === "failed")) {
        for (const [index, receipt] of receipts!.entries()) {
          const receiptHash = createHash("sha256").update(walletReceiptPayload(receipt)).digest("hex");
          await ledger.ingestVerified(receipt);
          await tx.atomicExecutionEffect.update({ where: { attemptId_leg: { attemptId: attempt.id, leg: index } }, data: { receiptHash } });
        }
        if (!attempt.selling) basket = transitionManualBasket(basket, { type: "atomic_failed", attemptId: attempt.id, quoteId: stillOpen.quoteId, signature: attempt.signature });
        await tx.atomicExecutionAttempt.update({ where: { id: attempt.id }, data: { state: "failed" } });
        await tx.manualExecutionReservation.deleteMany({ where: { wallet: attempt.wallet, attemptId: attempt.id } });
        if (!await compareAndSetBasket(tx, current.version, basket)) return bad("Basket changed during atomic failure reconciliation; reload.");
        await publishNotification(tx, { wallet: current.plan.browserScope ? `browser:${current.plan.browserScope}` : attempt.wallet, eventKey: `atomic:${attempt.id}:failed`, kind: "execution_failed", severity: "critical", title: "Atomic transaction failed", message: "The finalized transaction made no token changes. Its SOL fee is recorded; review the market before starting again.", href: `/basket/${attempt.basketId}` });
        return;
      }
      const acquired: [string, string, string] = ["", "", ""];
      for (const [index, receipt] of receipts!.entries()) {
        const effect = stillOpen.effects.find(row => row.leg === index);
        if (!effect) throw new Error("Atomic effect journal is incomplete");
        const receiptHash = createHash("sha256").update(walletReceiptPayload(receipt)).digest("hex");
        await ledger.ingestVerified(receipt);
        const id = `${attempt.id}:${index}`;
        await tx.trackedExecutionAttempt.createMany({ data: [{ id, wallet: attempt.wallet, basketId: attempt.basketId, leg: index, market: effect.market, mint: effect.mint, signature: attempt.signature, messageHash: attempt.messageHash, quoteId: stillOpen.quoteId, kind: attempt.selling ? "reduce" : "buy", inputMicro: effect.inputMicro, minimumMicro: effect.minimumMicro, state: "reconciled", receiptHash }], skipDuplicates: true });
        await tx.atomicExecutionEffect.update({ where: { attemptId_leg: { attemptId: attempt.id, leg: index } }, data: { receiptHash } });
        acquired[index] = receipt.trade!.quantityMicro;
      }
      if (attempt.selling) basket = { ...basket, stopped: true };
      else basket = transitionManualBasket(basket, { type: "atomic_reconciled", attemptId: attempt.id, quoteId: stillOpen.quoteId, signature: attempt.signature, acquiredMicro: acquired });
      await tx.atomicExecutionAttempt.update({ where: { id: attempt.id }, data: { state: "reconciled" } });
      await tx.manualExecutionReservation.deleteMany({ where: { wallet: attempt.wallet, attemptId: attempt.id } });
      if (!await compareAndSetBasket(tx, current.version, basket)) return bad("Basket changed during atomic reconciliation; reload.");
      await publishNotification(tx, { wallet: current.plan.browserScope ? `browser:${current.plan.browserScope}` : attempt.wallet, eventKey: `atomic:${attempt.id}:reconciled`, kind: "trade_confirmed", severity: "info", title: attempt.selling ? "Basket exit reconciled" : "Atomic basket reconciled", message: attempt.selling ? "The three finalized sales matched the approved exit." : "All three finalized buys matched the approved basket and were added to your positions.", href: `/basket/${attempt.basketId}` });
    });
    return this.inspect(attempt.wallet, attempt.basketId);
  }
  async inspect(wallet: string, id: string): Promise<TrackedBasketInspection<bigint>> {
    const observedAtUnix = Math.floor(Date.now() / 1000);
    const current = await this.owned(wallet, id);
    const { client } = this.chain.open(this.network);
    const owner = new PublicKey(wallet);
    const observations = this.chain.basketBalances
      ? await this.chain.basketBalances({ client, network: this.network, wallet: owner, strategy: current.strategy, markets: current.legs.map(l => new PublicKey(l.market)) })
        .then(results => current.legs.map(l => results.find(o => o.mint === l.mint)), () => current.legs.map(() => undefined))
      : await Promise.all(current.legs.map(async leg => {
        try { return (await this.chain.balances({ client, network: this.network, wallet: owner, market: new PublicKey(leg.market) })).find(o => o.mint === leg.mint); } catch { return undefined; }
      }));
    const ledger = new PortfolioLedger(this.db, this.network.collateralMint);
    const projections = await Promise.all(current.legs.map(l => ledger.read(wallet, l.market)));
    const pendingReduction = await this.db.trackedExecutionAttempt.findFirst({ where: { wallet, basketId: id, kind: "reduce", state: { in: OPEN_ATTEMPT_STATES } }, select: { id: true } });
    const pendingAtomic = await this.db.atomicExecutionAttempt.findFirst({ where: { wallet, basketId: id, state: { in: ["broadcasting", "submitted", "unknown"] } }, select: { id: true } });
    const unresolved = pendingAtomic !== null || pendingReduction !== null || current.basket.legs.some(l => ["awaiting_signature", "submitted", "unknown", "confirmed"].includes(l.status));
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
    const position = basketPosition(id, current.legs.map((leg, i) => ({
      ...leg, projection: projections[i]!, throughSlot: projections[i]!.throughSlot, observation: unresolved ? undefined : observations[i],
    })), current.strategy);
    let settledLossCost = 0n;
    const catalogGroup = await this.catalog.get(current.plan.groupAddress);
    if (complete && catalogGroup?.observation?.resolved) {
      const finalized = await readQuoteGroup(client, new PublicKey(current.plan.groupAddress), () => Math.floor(Date.now() / 1000), "finalized").catch(() => null);
      if (finalized?.group.resolved &&
          groupFingerprint({ ...finalized.group, resolved: false, winningLeg: UNRESOLVED_WINNING_LEG }) === current.plan.fingerprint) {
        const winner = finalized.group.winningLeg;
        if (winner === UNRESOLVED_WINNING_LEG || validLegIndex(winner, finalized.group.legs.length)) {
          const consistent = finalized.group.legs.every((leg, i) => !leg.resolved ||
            leg.winningSide === (winner === i ? "yes" : "no"));
          if (consistent) for (const [i, leg] of finalized.group.legs.entries()) {
            if (!leg.resolved || leg.winningSide === current.strategy) continue;
            const holding = position.holdings[i];
            const quantity = current.strategy === "yes" ? holding?.yesTokens : holding?.noTokens;
            if (!quantity) { realizedKnown = false; continue; }
            if (quantity.amount === 0n) continue;
            if (!holding?.remainingCost) { realizedKnown = false; continue; }
            hasAllocation = true;
            settledLossCost += holding.remainingCost.amount;
          }
        }
      }
      if ((await this.owned(wallet, id)).version !== current.version) return bad("Basket changed during settlement observation; inspect again.");
    }
    const receipts = { acquisitionMicro: complete ? acquisition : null, reductionMicro: complete ? reduction : null,
      claimMicro: complete ? claim : null, realizedMicro: complete && realizedKnown && hasAllocation ? realized - settledLossCost : null, feeLamports, sharedFeeLamports };
    // Nothing is offered for sale while a transaction is unconfirmed or the records have gaps.
    const sale = !complete || catalogGroup?.observation?.resolved ? null : await basketSaleQuote({
      ledger, wallet, basketId: id, strategy: current.strategy, legs: current.legs, snapshot: this.saleSnapshot(current.plan.groupAddress), nowUnix: observedAtUnix,
    }).catch(() => null);
    return { ...latest, receipts, sale, position: { observedAtUnix, unresolved, ...position } };
  }
}
