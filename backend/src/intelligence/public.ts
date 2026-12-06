import type { PrismaClient } from "@prisma/client";
import { DEFAULT_BUDGET_MICRO, paritySpark, rankParity, signedDriftPpm, summarizeParityWindow, type BasketEffect, type ParityMarket, type MarketHistoryPoint, type ParityReport, type PublicStats } from "@paritypilot/domain";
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
// The windows are summaries and a 96-point trend, so they read a sample: one reading every five minutes for the
// day and one every half hour for the week, about 620 rows a market. Both land on the readings that carry the
// sized quotes. Reading every row took minutes on a small host with the database across a network.
const DAY_SAMPLE_SECONDS = 300;
const WEEK_SAMPLE_SECONDS = 1_800;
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
  private readonly cache = new Map<"parity" | "stats", { atUnix: number; value: Promise<unknown>; settled: boolean }>();
  // Decoded readings per market, kept between reports so each report reads only what was recorded since the last.
  private readonly series = new Map<string, { day: MarketHistoryPoint[]; week: MarketHistoryPoint[] }>();

  constructor(private readonly db: PrismaClient, private readonly catalog: CatalogService, private readonly network: NetworkConfig,
    private readonly history: MarketIntelligence, private readonly now = () => Math.floor(Date.now() / 1000),
    private readonly sampleSeconds = { day: DAY_SAMPLE_SECONDS, week: WEEK_SAMPLE_SECONDS }) {}

  parity(): Promise<ParityReport> { return this.cached("parity", () => this.computeParity()) as Promise<ParityReport>; }
  stats(): Promise<PublicStats> { return this.cached("stats", () => this.computeStats()) as Promise<PublicStats>; }

  private cached(key: "parity" | "stats", compute: () => Promise<unknown>) {
    const now = this.now();
    const entry = this.cache.get(key);
    // A first computation still running is shared however long it takes; starting another would only slow both.
    if (entry && (!entry.settled || now - entry.atUnix < CACHE_SECONDS)) return entry.value;
    const value = compute();
    if (entry?.settled) {
      // A visitor is never made to wait for a recomputation: the last report is served until the new one is ready.
      const refreshing = { ...entry, atUnix: now };
      this.cache.set(key, refreshing);
      value.then(() => { if (this.cache.get(key) === refreshing) this.cache.set(key, { atUnix: this.now(), value, settled: true }); },
        () => { if (this.cache.get(key) === refreshing) this.cache.set(key, entry); });
      return entry.value;
    }
    const first = { atUnix: now, value, settled: false };
    this.cache.set(key, first);
    // A failed computation is not remembered; the next caller retries.
    value.then(() => { first.settled = true; }, () => { if (this.cache.get(key) === first) this.cache.delete(key); });
    return value;
  }

  /**
   * The sampled readings of one window, oldest first. Only rows newer than the ones already held are read. The range
   * is on the bucket, not the observation time, so the (market, bucket) index answers it without reading every row.
   */
  private async window(group: string, kind: "day" | "week", span: number, sampleSeconds: number, now: number) {
    const held = this.series.get(group) ?? { day: [], week: [] };
    this.series.set(group, held);
    const points = held[kind];
    const after = Math.max(now - span, points.at(-1)?.observedAtUnix ?? 0);
    const rows = await this.db.$queryRaw<ObservationRow[]>`
      SELECT "groupAddress", "observedAtUnix", "slot", "fingerprint", "payload", "payloadHash"
      FROM "MarketObservation"
      WHERE "groupAddress" = ${group} AND "bucketUnix" > ${after} AND "bucketUnix" <= ${now}
        AND "bucketUnix" % ${sampleSeconds} = 0
      ORDER BY "bucketUnix" ASC
      LIMIT ${ROW_LIMIT + 1}`;
    for (const row of rows.slice(0, ROW_LIMIT)) points.push(decodeObservation({ ...row, observedAtUnix: Number(row.observedAtUnix) }));
    const expired = points.findIndex(point => point.observedAtUnix > now - span);
    points.splice(0, expired === -1 ? points.length : expired);
    // A window cut short here is completed by the next report, which continues from the last reading held.
    return { points, truncated: rows.length > ROW_LIMIT };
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
    const shown = new Set(visible.map(record => record.groupAddress));
    for (const group of this.series.keys()) if (!shown.has(group)) this.series.delete(group);
    const markets: ParityMarket[] = [];
    for (const record of visible) {
      const group = record.groupAddress;
      const approval = [...await this.catalog.approvals(group)].reverse().find(event => event.newStatus === "approved" && event.fingerprint === record.approvedFingerprint);
      const [dayWindow, weekWindow, latestRow] = await Promise.all([
        this.window(group, "day", DAY, this.sampleSeconds.day, now),
        this.window(group, "week", WEEK, this.sampleSeconds.week, now),
        this.db.marketObservation.findFirst({
          where: { groupAddress: group, observedAtUnix: { gt: now - LIVE_SECONDS, lte: now } }, orderBy: { observedAtUnix: "desc" },
          select: { groupAddress: true, observedAtUnix: true, slot: true, fingerprint: true, payload: true, payloadHash: true },
        }),
      ]);
      const day = dayWindow.points, week = weekWindow.points;
      const latest = latestRow ? decodeObservation(latestRow) : day.at(-1);
      const current = latest?.yesPrices && now - latest.observedAtUnix <= LIVE_SECONDS
        ? { observedAtUnix: latest.observedAtUnix, driftPpm: signedDriftPpm(latest.yesPrices) } : null;
      markets.push({
        groupAddress: group, name: record.name, source: record.source, ...(approval ? { reviewedBy: reviewedBy(approval) } : {}), outcomeLabels: record.outcomeLabels, endUnix: record.endUnix,
        open: now < record.endUnix && record.approvalStatus === "approved",
        current,
        windows: {
          "24h": summarizeParityWindow(day, budgetMicro, dayWindow.truncated),
          "7d": summarizeParityWindow(week, budgetMicro, weekWindow.truncated),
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
