import type { PrismaClient } from "@prisma/client";
import { DEFAULT_BUDGET_MICRO, paritySpark, rankParity, signedDriftPpm, summarizeParityWindow, type BasketEffect, type ParityMarket, type ParityReport, type PublicStats } from "@paritypilot/domain";
import type { NetworkConfig } from "@paritypilot/protocol";
import { reviewedBy } from "../catalog/auto-approval.js";
import type { CatalogService } from "../catalog/service.js";
import { decodeStoredReceipt } from "../portfolio/service.js";
import { verifiedCompletion } from "./analytics.js";
import { receiptKey } from "./conversion.js";
import { decodeObservation, type MarketIntelligence } from "./history.js";

const CACHE_SECONDS = 60;
const DAY = 86_400;
const WEEK = 7 * DAY;
// One 15-second bucket every two minutes keeps a week to about 5,000 rows per market.
const WEEK_SAMPLE_SECONDS = 120;
const ROW_LIMIT = 5_000;
const MARKET_LIMIT = 50;
// A price counts as "before" or "after" a buy only if it was recorded within this long of it.
const EFFECT_WINDOW_SECONDS = 600;
const EFFECT_SETTLE_SECONDS = 20;
const LIVE_SECONDS = 60;

type ObservationRow = { groupAddress: string; observedAtUnix: number; slot: string; fingerprint: string; payload: string; payloadHash: string };

/**
 * Read-only public figures. Both reports are recomputed at most once a minute and shared between callers, so
 * public traffic cannot turn them into a database load multiplier.
 */
export class PublicMetrics {
  private readonly cache = new Map<"parity" | "stats", { atUnix: number; value: Promise<unknown> }>();

  constructor(private readonly db: PrismaClient, private readonly catalog: CatalogService, private readonly network: NetworkConfig,
    private readonly history: MarketIntelligence, private readonly now = () => Math.floor(Date.now() / 1000)) {}

  parity(): Promise<ParityReport> { return this.cached("parity", () => this.computeParity()) as Promise<ParityReport>; }
  stats(): Promise<PublicStats> { return this.cached("stats", () => this.computeStats()) as Promise<PublicStats>; }

  private cached(key: "parity" | "stats", compute: () => Promise<unknown>) {
    const now = this.now();
    const entry = this.cache.get(key);
    if (entry && now - entry.atUnix < CACHE_SECONDS) return entry.value;
    const value = compute();
    this.cache.set(key, { atUnix: now, value });
    // A failed computation is not remembered; the next caller retries.
    value.catch(() => { if (this.cache.get(key)?.value === value) this.cache.delete(key); });
    return value;
  }

  private async computeParity(): Promise<ParityReport> {
    const now = this.now();
    const budgetMicro = DEFAULT_BUDGET_MICRO.toString();
    const records = (await this.catalog.list()).filter(record => record.programId === this.network.programId);
    const visible = [];
    for (const record of records) {
      if (visible.length >= MARKET_LIMIT) break;
      if (await this.history.isPublic(record.groupAddress)) visible.push(record);
    }
    const markets: ParityMarket[] = [];
    for (const record of visible) {
      const group = record.groupAddress;
      const approval = [...await this.catalog.approvals(group)].reverse().find(event => event.newStatus === "approved" && event.fingerprint === record.approvedFingerprint);
      const [dayRows, weekRows] = await Promise.all([
        this.db.marketObservation.findMany({
          where: { groupAddress: group, observedAtUnix: { gt: now - DAY, lte: now } },
          orderBy: { observedAtUnix: "desc" }, take: ROW_LIMIT * 2 + 1,
          select: { groupAddress: true, observedAtUnix: true, slot: true, fingerprint: true, payload: true, payloadHash: true },
        }),
        this.db.$queryRaw<ObservationRow[]>`
          SELECT "groupAddress", "observedAtUnix", "slot", "fingerprint", "payload", "payloadHash"
          FROM "MarketObservation"
          WHERE "groupAddress" = ${group} AND "observedAtUnix" > ${now - WEEK} AND "observedAtUnix" <= ${now}
            AND MOD("bucketUnix", ${WEEK_SAMPLE_SECONDS}) = 0
          ORDER BY "observedAtUnix" DESC
          LIMIT ${ROW_LIMIT + 1}`,
      ]);
      const dayLimit = ROW_LIMIT * 2;
      const day = dayRows.slice(0, dayLimit).reverse().map(decodeObservation);
      const week = weekRows.slice(0, ROW_LIMIT).reverse().map(row => decodeObservation({ ...row, observedAtUnix: Number(row.observedAtUnix) }));
      const latest = day.at(-1);
      const current = latest?.yesPrices && now - latest.observedAtUnix <= LIVE_SECONDS
        ? { observedAtUnix: latest.observedAtUnix, driftPpm: signedDriftPpm(latest.yesPrices) } : null;
      markets.push({
        groupAddress: group, name: record.name, source: record.source, ...(approval ? { reviewedBy: reviewedBy(approval) } : {}), outcomeLabels: record.outcomeLabels, endUnix: record.endUnix,
        open: now < record.endUnix && record.approvalStatus === "approved",
        current,
        windows: {
          "24h": summarizeParityWindow(day, budgetMicro, dayRows.length > dayLimit),
          "7d": summarizeParityWindow(week, budgetMicro, weekRows.length > ROW_LIMIT),
        },
        spark: paritySpark(day, now),
        basketEffect: await this.basketEffect(group, now),
      });
    }
    return { asOfUnix: now, budgetMicro, coverage: "collected_observations_only", markets: rankParity(markets) };
  }

  /** The recorded gap just before the first confirmed buy through the app on this market, and just after the latest. */
  private async basketEffect(group: string, now: number): Promise<BasketEffect | null> {
    const buys = await this.db.trackedExecutionAttempt.findMany({
      where: { kind: "buy", state: "reconciled", plan: { groupAddress: group } }, select: { createdAt: true }, orderBy: { createdAt: "asc" }, take: ROW_LIMIT,
    });
    if (buys.length === 0) return null;
    const firstUnix = Math.floor(buys[0]!.createdAt.getTime() / 1000);
    const lastUnix = Math.floor(buys.at(-1)!.createdAt.getTime() / 1000);
    const select = { groupAddress: true, observedAtUnix: true, slot: true, fingerprint: true, payload: true, payloadHash: true } as const;
    const priced = (rows: ObservationRow[]) => rows.map(decodeObservation).find(point => point.yesPrices);
    const [earlier, later] = await Promise.all([
      this.db.marketObservation.findMany({ where: { groupAddress: group, observedAtUnix: { lt: firstUnix, gt: firstUnix - EFFECT_WINDOW_SECONDS } }, orderBy: { observedAtUnix: "desc" }, take: 8, select }),
      // A buy is recorded before it confirms, so the first price counted as "after" comes a little later.
      this.db.marketObservation.findMany({ where: { groupAddress: group, observedAtUnix: { gt: lastUnix + EFFECT_SETTLE_SECONDS, lte: Math.min(now, lastUnix + EFFECT_WINDOW_SECONDS) } }, orderBy: { observedAtUnix: "asc" }, take: 8, select }),
    ]);
    const before = priced(earlier), after = priced(later);
    if (!before?.yesPrices || !after?.yesPrices) return null;
    return {
      buys: buys.length,
      before: { observedAtUnix: before.observedAtUnix, driftPpm: signedDriftPpm(before.yesPrices) },
      after: { observedAtUnix: after.observedAtUnix, driftPpm: signedDriftPpm(after.yesPrices) },
    };
  }

  private async computeStats(): Promise<PublicStats> {
    const now = this.now();
    const [receipts, classifications, plans, claims, records] = await Promise.all([
      this.db.walletReceipt.findMany({ orderBy: [{ createdAt: "desc" }, { wallet: "asc" }, { market: "asc" }, { signature: "asc" }], take: ROW_LIMIT + 1 }),
      this.db.activityClassification.findMany({ where: { category: "operator_test" }, select: { wallet: true } }),
      this.db.trackedBasketPlan.findMany({ where: { attempts: { some: { state: "reconciled" } } }, include: { attempts: true }, orderBy: { createdAt: "desc" }, take: ROW_LIMIT + 1 }),
      this.db.trackedClaimAttempt.findMany({ where: { state: "reconciled" }, take: ROW_LIMIT + 1 }),
      this.catalog.list(),
    ]);
    // Wallets the operator declared as their own tests are left out of public figures.
    const testWallets = new Set(classifications.map(row => row.wallet));
    const loaded = receipts.slice(0, ROW_LIMIT);
    const verified = loaded.map(row => decodeStoredReceipt(row, this.network.collateralMint));
    const evidence = new Map(verified.map(receipt => [receiptKey(receipt.wallet, receipt.market, receipt.signature), receipt]));
    const hashes = new Map(loaded.map(row => [receiptKey(row.wallet, row.market, row.signature), row.payloadHash]));
    const signatureCounts = new Map<string, number>();
    for (const receipt of verified) signatureCounts.set(receipt.signature, (signatureCounts.get(receipt.signature) ?? 0) + 1);
    const single = (signature: string) => signatureCounts.get(signature) === 1;

    let tradedMicro = 0n, swapTransactions = 0;
    const wallets = new Set<string>();
    for (const receipt of verified) {
      if (testWallets.has(receipt.wallet) || !single(receipt.signature) || receipt.outcome !== "success" || !receipt.trade) continue;
      swapTransactions++;
      tradedMicro += BigInt(receipt.trade.collateralMicro);
      wallets.add(receipt.wallet);
    }
    const feeRows = loaded.filter(row => !testWallets.has(row.wallet) && single(row.signature) &&
      evidence.get(receiptKey(row.wallet, row.market, row.signature))?.trade && row.protocolFeeMicro !== null && /^\d+$/.test(row.protocolFeeMicro));
    const claimsSettled = claims.slice(0, ROW_LIMIT).filter(claim => !testWallets.has(claim.wallet) && single(claim.signature) &&
      evidence.get(receiptKey(claim.wallet, claim.market, claim.signature))?.claim).length;
    const completed = plans.slice(0, ROW_LIMIT).filter(plan => !testWallets.has(plan.wallet)).filter(verifiedCompletion(evidence, hashes, signatureCounts));
    const names = new Map(records.map(record => [record.groupAddress, record.name]));
    return {
      asOfUnix: now,
      basis: "finalized_receipts",
      completedBaskets: completed.length,
      swapTransactions,
      tradedMicro: tradedMicro.toString(),
      claimsSettled,
      protocolFeesMicro: feeRows.length ? feeRows.reduce((sum, row) => sum + BigInt(row.protocolFeeMicro!), 0n).toString() : null,
      walletAddresses: wallets.size,
      excludedTestWallets: testWallets.size,
      latestBaskets: completed.slice(0, 3).map(plan => ({
        groupAddress: plan.groupAddress, name: names.get(plan.groupAddress) ?? null, strategy: plan.strategy === "yes" ? "yes" as const : "no" as const,
        signatures: plan.attempts.filter(attempt => attempt.kind === "buy" && attempt.state === "reconciled").sort((left, right) => left.leg - right.leg).map(attempt => attempt.signature),
      })),
      truncated: receipts.length > ROW_LIMIT || plans.length > ROW_LIMIT || claims.length > ROW_LIMIT,
    };
  }
}
