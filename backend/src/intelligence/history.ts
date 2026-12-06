import { supportedOutcomeCount } from "@paritypilot/domain";
import { createHash, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { PublicKey } from "@solana/web3.js";
import { DEFAULT_BUDGET_MICRO, DEFAULT_SLIPPAGE_BPS, PRESET_BUDGETS_MICRO, RECORDED_SPACING_SECONDS, REGULAR_CUTOFF_SECONDS, groupFingerprint, sampleHistory, summarizeMarketHistory, validateHistoryPoint, type HistoricalClosePrices, type MarketHistoryPoint, type ScannerHistory } from "@paritypilot/domain";
import { quoteGroupMarkets } from "@paritypilot/protocol/quotes";
import { analyzeMarketSizes } from "@paritypilot/protocol";
import type { CatalogReadRow, NetworkConfig } from "@paritypilot/protocol";
import { CatalogRequestError, type CatalogService } from "../catalog/service.js";
import { createSkippingDuplicates } from "../db.js";
// A history answer is reused for this long; a chart of a day does not change faster than its readings arrive.
const HISTORY_ANSWER_SECONDS = 30;
// Decoded day windows kept in memory, most recently viewed markets first to stay.
const HELD_DAY_MARKETS = 4;
// A closed market's last recorded prices are settled history. They are kept for ten minutes, for every market Monitor can list.
const CLOSE_PRICE_REUSE_SECONDS = 600;
const CLOSE_PRICES_HELD = 500;
// Spacing of the readings each window is read at. All are multiples of a minute, the readings that carry sized quotes.
const HISTORY_SPACING_SECONDS = { "24h": 60, "7d": 600, "30d": 1_800 } as const;
export const HISTORY_WINDOWS = { "24h": 86400, "7d": 604800, "30d": 2592000 } as const;
export function historyWindow(value: unknown): keyof typeof HISTORY_WINDOWS {
  if (value === undefined) return "24h";
  if (typeof value !== "string" || !(value in HISTORY_WINDOWS) || !Object.hasOwn(HISTORY_WINDOWS,value)) throw new CatalogRequestError("History window must be 24h, 7d or 30d.",400);
  return value as keyof typeof HISTORY_WINDOWS;
}
export class MarketIntelligence {
  constructor(private readonly db: PrismaClient, private readonly catalog: CatalogService, private readonly network: NetworkConfig, private readonly now = () => Math.floor(Date.now()/1000),
    private readonly reuse: { answerSeconds: number; heldDayMarkets: number; spacingSeconds: Record<keyof typeof HISTORY_WINDOWS, number> } =
      { answerSeconds: HISTORY_ANSWER_SECONDS, heldDayMarkets: HELD_DAY_MARKETS, spacingSeconds: HISTORY_SPACING_SECONDS },
    // Readings are written through the connection that records sends, so two connections never write at once.
    private readonly writes: PrismaClient = db) {}
  private readonly lastBucket = new Map<string, number>();
  private readonly answers = new Map<string, { atUnix: number; value: ScannerHistory }>();
  private readonly days = new Map<string, MarketHistoryPoint[]>();
  async capture(observed: number | readonly number[], priced: readonly CatalogReadRow[] = []) {
    const byGroup = new Map(priced.map(row => [row.group.groupAddress, row]));
    const times = new Set(typeof observed === "number" ? [observed] : observed);
    const records = await this.catalog.list();
    let captured = 0;
    for (const record of records.slice(0,1000)) {
      const g = record.observation;
      if (!g || !times.has(g.observedAtUnix) || record.programId !== this.network.programId || !supportedOutcomeCount(g.legs.length) || g.legs.some(l=>l.collateralMint!==this.network.collateralMint)) continue;
      const observedAtUnix = g.observedAtUnix;
      const bucketUnix = Math.floor(observedAtUnix / RECORDED_SPACING_SECONDS) * RECORDED_SPACING_SECONDS;
      // This process is the only recorder, so the last bucket it wrote says whether this one is taken; after a
      // restart the unique index turns a repeat into a skipped insert.
      if (this.lastBucket.get(g.groupAddress) === bucketUnix) continue;
      const review = record.approvedFingerprint !== null && record.approvedFingerprint === record.latest?.fingerprint && (await this.catalog.approvals(g.groupAddress)).some(a=>a.newStatus==="approved"&&a.fingerprint===record.approvedFingerprint&&a.reviewEvidence);
      const q = record.quote?.quotedAtUnix === observedAtUnix && record.quote.observationSlot === g.slot ? record.quote : null;
      const pricedRow = byGroup.get(g.groupAddress);
      const coherent = pricedRow && pricedRow.group.slot === g.slot && pricedRow.group.observedAtUnix === observedAtUnix ? pricedRow : null;
      // Sizing every preset on both sides is the expensive part of a record. It is kept once a minute, and the
      // loop yields first so price updates and page requests are served between markets.
      await new Promise<void>(resolve => setImmediate(resolve));
      const sized = coherent && bucketUnix % 60 === 0 ? coherent : null;
      const yesQuotes = sized
        ? analyzeMarketSizes(sized.markets, [...PRESET_BUDGETS_MICRO], DEFAULT_SLIPPAGE_BPS, "yes", observedAtUnix, observedAtUnix)
          .map(scenario => ({ budgetMicro: scenario.budgetMicro, spendMicro: scenario.inputMicro ?? null, protectedSurplusMicro: scenario.protectedSurplusMicro ?? null,
            optimisticSurplusMicro: scenario.optimisticSurplusMicro ?? null,
            eligible: scenario.status === "estimate" && BigInt(scenario.protectedSurplusMicro ?? "0") > 0n, reason: scenario.reason ?? null }))
        : undefined;
      const presetQuotes = sized
        ? PRESET_BUDGETS_MICRO.flatMap(budget => budget === DEFAULT_BUDGET_MICRO ? [] : [quoteGroupMarkets(sized.markets, observedAtUnix, budget)])
          .map(({ budgetMicro, spendMicro, protectedSurplusMicro, optimisticSurplusMicro, eligible, reason }) => ({ budgetMicro, spendMicro: spendMicro ?? null, protectedSurplusMicro, optimisticSurplusMicro, eligible, reason }))
        : undefined;
      const point: MarketHistoryPoint = { groupAddress:g.groupAddress,outcomeLabels:g.legs.map(l=>l.label),legAddresses:g.legs.map(l=>l.address),observedAtUnix,slot:g.slot,fingerprint:record.latest?.fingerprint ?? "unobserved",source:record.source,approvalStatus:record.approvalStatus,reviewed:review, reasons:record.latest?.reasons??["unobserved"],yesPrices:q?.yesPrices??null,presetQuotes,yesQuotes,quote:q?{budgetMicro:q.budgetMicro,spendMicro:q.spendMicro??null,protectedSurplusMicro:q.protectedSurplusMicro,optimisticSurplusMicro:q.optimisticSurplusMicro,eligible:q.eligible,reason:q.reason}:null };
      validateHistoryPoint(point); const payload=JSON.stringify(point);
      const quoteSnapshot = coherent?.quoteSnapshot && groupFingerprint(coherent.group) === groupFingerprint(g) ? JSON.stringify(coherent.quoteSnapshot) : null;
      const quoteSnapshotHash = quoteSnapshot ? createHash("sha256").update(quoteSnapshot).digest("hex") : null;
      const result=await createSkippingDuplicates(row => this.writes.marketObservation.create(row), [{id:randomUUID(),groupAddress:g.groupAddress,observedAtUnix,bucketUnix,slot:g.slot,fingerprint:point.fingerprint,payload,quoteSnapshot,quoteSnapshotHash,payloadHash:createHash("sha256").update(payload).digest("hex")}]);
      this.lastBucket.set(g.groupAddress, bucketUnix);
      captured+=result.count;
    }
    return {captured,groupsTruncated:records.length>1000};
  }
  private readonly closes = new Map<string, { key: string; atUnix: number; value: HistoricalClosePrices }>();
  async isPublic(group: string) {
    const record=await this.catalog.get(group);
    return !!record && ["approved","suspended"].includes(record.approvalStatus) && record.approvedFingerprint!==null && (await this.catalog.approvals(group)).some(a=>a.newStatus==="approved"&&a.fingerprint===record.approvedFingerprint&&a.reviewEvidence);
  }
  async lastRecordedPrices(group: string): Promise<HistoricalClosePrices> {
    try { if (new PublicKey(group).toBase58() !== group) throw Error(); }
    catch { throw new CatalogRequestError("Canonical group address required.",400); }
    if (!await this.isPublic(group)) throw new CatalogRequestError("Market history is not in the reviewed catalog.",404);
    const record = await this.catalog.get(group);
    if (!record?.observation) throw new CatalogRequestError("Market observation unavailable.",404);
    const cutoffUnix = record.endUnix - (record.latest?.lane === "short_expiry_demo" ? 0 : REGULAR_CUTOFF_SECONDS);
    // Price accounts stop being useful for the live quote after cutoff. Read the
    // most recent reviewed observation at or before that point for display only.
    // Almost always the newest reading qualifies, so readings are fetched a few at a time, newest first.
    // Past the cutoff no later reading can qualify, so the answer is kept instead of read again on every view.
    const closeKey = `${group}:${cutoffUnix}:${record.source}:${record.approvedFingerprint}:${record.outcomeLabels.join("|")}:${record.legAddresses.join("|")}`;
    const kept = this.closes.get(group);
    if (kept && kept.key === closeKey && this.now() - kept.atUnix < CLOSE_PRICE_REUSE_SECONDS) return kept.value;
    const PAGE = 20, MAX_ROWS = 10_000;
    let before = cutoffUnix + 1;
    for (let read = 0; read < MAX_ROWS; read += PAGE) {
      const rows = await this.db.marketObservation.findMany({
        where: { groupAddress: group, observedAtUnix: { lt: before } },
        orderBy: { observedAtUnix: "desc" },
        take: PAGE,
        select: { groupAddress: true, observedAtUnix: true, slot: true, fingerprint: true, payload: true, payloadHash: true },
      });
      for (const row of rows) {
        const point = decodeObservation(row);
        if (!point.yesPrices || !point.reviewed || point.approvalStatus !== "approved" || point.source !== record.source ||
            point.outcomeLabels.some((label,index) => label !== record.outcomeLabels[index]) ||
            point.legAddresses.some((address,index) => address !== record.legAddresses[index])) continue;
        const value: HistoricalClosePrices = { groupAddress: group, cutoffUnix, price: {
          observedAtUnix: point.observedAtUnix, slot: point.slot,
          outcomeLabels: point.outcomeLabels, yesPrices: point.yesPrices,
        } };
        if (this.now() > cutoffUnix) {
          this.closes.delete(group); this.closes.set(group, { key: closeKey, atUnix: this.now(), value });
          while (this.closes.size > CLOSE_PRICES_HELD) this.closes.delete(this.closes.keys().next().value!);
        }
        return value;
      }
      if (rows.length < PAGE) break;
      before = rows.at(-1)!.observedAtUnix;
    }
    return { groupAddress: group, cutoffUnix, price: null };
  }
  async history(group: string, window: keyof typeof HISTORY_WINDOWS, maximum=360, operator=false): Promise<ScannerHistory> {
    try{if(new PublicKey(group).toBase58()!==group)throw Error();}catch{throw new CatalogRequestError("Canonical group address required.",400);}
    if (!Number.isSafeInteger(maximum)||maximum<2||maximum>720) throw new CatalogRequestError("Choose 2–720 history points.",400);
    if (!operator && !await this.isPublic(group)) throw new CatalogRequestError("Group history is not in the reviewed catalog.",404);
    const now=this.now(),since=now-HISTORY_WINDOWS[window];
    const key = `${group}:${window}:${maximum}`;
    const answered = this.answers.get(key);
    if (answered && now - answered.atUnix < this.reuse.answerSeconds) return answered.value;
    // A window is read as a sample: one reading a minute for the day, fewer for the longer ones. The range and the
    // spacing are both taken from the bucket, which the (market, bucket) index answers without reading the rows
    // between. Reading every row of a day took seconds against a database across a network.
    const spacing = this.reuse.spacingSeconds[window];
    const rawLimit = Math.floor(HISTORY_WINDOWS[window] / spacing) + 1;
    // The readings of the day window are kept decoded for the markets viewed most recently, so a later view
    // reads only what was recorded since. Other windows are read whole each time.
    const held = window === "24h" ? this.days.get(group) ?? [] : [];
    const after = Math.max(since - 1, held.at(-1)?.observedAtUnix ?? 0);
    const rows = await this.db.$queryRaw<Array<StoredObservation>>`
      SELECT "groupAddress", "observedAtUnix", "slot", "fingerprint", "payload", "payloadHash" FROM "MarketObservation"
      WHERE "groupAddress" = ${group} AND "bucketUnix" > ${after} AND "bucketUnix" <= ${now} AND "bucketUnix" % ${spacing} = 0
      ORDER BY "bucketUnix" DESC LIMIT ${rawLimit + 1}`;
    const expired = held.findIndex(point => point.observedAtUnix >= since);
    const points = [...held.slice(expired === -1 ? held.length : expired), ...rows.slice(0, rawLimit).reverse()
      .map(row => decodeObservation({ ...row, observedAtUnix: Number(row.observedAtUnix) })).filter(point => point.observedAtUnix >= since)].slice(-rawLimit);
    if (window === "24h") {
      this.days.delete(group); this.days.set(group, points);
      while (this.days.size > this.reuse.heldDayMarkets) this.days.delete(this.days.keys().next().value!);
    }
    const value: ScannerHistory = {groupAddress:group,window,requestedSinceUnix:since,asOfUnix:now,coverage:"collected_observations_only",truncated:rows.length>rawLimit,sampled:points.length>maximum,series:sampleHistory(points,maximum,spacing),summary:summarizeMarketHistory(points,spacing)};
    this.answers.set(key, { atUnix: now, value });
    for (const [other, answer] of this.answers) if (now - answer.atUnix >= this.reuse.answerSeconds) this.answers.delete(other);
    return value;
  }
}

type StoredObservation = Pick<MarketHistoryPoint, "groupAddress" | "observedAtUnix" | "slot" | "fingerprint"> & { payload: string; payloadHash: string };
export function decodeObservation(row: StoredObservation): MarketHistoryPoint {
  if (createHash("sha256").update(row.payload).digest("hex") !== row.payloadHash) throw Error("History checksum mismatch");
  const point = JSON.parse(row.payload) as MarketHistoryPoint;
  validateHistoryPoint(point);
  if (point.groupAddress !== row.groupAddress || point.observedAtUnix !== row.observedAtUnix ||
      point.slot !== row.slot || point.fingerprint !== row.fingerprint) throw Error("History identity mismatch");
  return point;
}
