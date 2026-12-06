import { supportedOutcomeCount } from "@paritypilot/domain";
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { PublicKey } from "@solana/web3.js";
import { ACTIVITY_CATEGORIES, summarizeVerifiedActivity, receiptMatchesManualPurchase, commitmentFitsBudget, musdc, PRESET_BUDGETS_MICRO, RECORDED_SPACING_SECONDS, summarizeMarketHistory, type ActivityCategory, type MarketHistoryPoint, type ActivityClassification, type AnalyticsReport, type WalletReceipt } from "@paritypilot/domain";
import type { NetworkConfig } from "@paritypilot/protocol";
import type { CatalogService } from "../catalog/service.js";
import { CatalogRequestError } from "../catalog/service.js";
import { decodeStoredReceipt } from "../portfolio/service.js";
import { conversionReport, receiptKey } from "./conversion.js";
import { decodeObservation, MarketIntelligence, historyWindow, HISTORY_WINDOWS } from "./history.js";
export class IntelligenceAnalytics {
  constructor(private readonly db: PrismaClient, private readonly catalog: CatalogService, private readonly network: NetworkConfig, private readonly history: MarketIntelligence, private readonly now=()=>Math.floor(Date.now()/1000), private readonly writes: PrismaClient = db) {}
  async report(body: Record<string,unknown>): Promise<AnalyticsReport<bigint>> {
    const window=historyWindow(body.window);
    const now=this.now();
    const [groups,receipts,classifications,observations,events,completed,preparations,claims,historyRows]=await Promise.all([
      this.catalog.list(),this.db.walletReceipt.findMany({orderBy:[{createdAt:"desc"},{wallet:"asc"},{market:"asc"},{signature:"asc"}],take:5001}),this.db.activityClassification.findMany(),
      this.db.marketObservation.groupBy({by:["groupAddress"],where:{observedAtUnix:{gte:now-HISTORY_WINDOWS[window],lte:now}},_count:true,_min:{observedAtUnix:true},_max:{observedAtUnix:true}}),
      this.db.activityClassificationEvent.findMany({orderBy:[{at:"desc"},{id:"desc"}],take:50}),
      this.db.trackedBasketPlan.findMany({where:{attempts:{some:{state:"reconciled"}}},include:{attempts:true},orderBy:{id:"asc"},take:5001}),
      this.db.hostedPreparation.findMany({ where: { action: "buy", leg: 0,
        createdAt: { gte: new Date((now - HISTORY_WINDOWS[window]) * 1000), lt: new Date((now + 1) * 1000) } },
        orderBy: { createdAt: "desc" }, take: 5001 }),
      this.db.trackedClaimAttempt.findMany({ where: { state: "reconciled" }, take: 5001 }),
      this.db.marketObservation.findMany({ where: { observedAtUnix: { gte: now - HISTORY_WINDOWS[window], lte: now } },
        orderBy: [{ observedAtUnix: "desc" }, { groupAddress: "asc" }], take: 30_001 }),
    ]);
    const verified = receipts.slice(0, 5000).map(row => decodeStoredReceipt(row, this.network.collateralMint));
    const categories=new Map(classifications.map(row=>{if(!ACTIVITY_CATEGORIES.includes(row.category as ActivityCategory))throw Error("Unknown activity classification");return[row.wallet,row.category as ActivityCategory];}));
    const evidence=new Map(verified.map(r=>[receiptKey(r.wallet,r.market,r.signature),r]));
    const hashes=new Map(receipts.slice(0,5000).map(r=>[receiptKey(r.wallet,r.market,r.signature),r.payloadHash]));
    const signatureCounts=new Map<string,number>();for(const r of verified)signatureCounts.set(r.signature,(signatureCounts.get(r.signature)??0)+1);
    const completedBaskets=completed.slice(0,5000).filter(verifiedCompletion(evidence,hashes,signatureCounts));
    const attempts = completed.slice(0, 5000).flatMap(plan => plan.attempts).filter(attempt => {
      const key = receiptKey(attempt.wallet, attempt.market, attempt.signature);
      return attempt.state === "reconciled" && signatureCounts.get(attempt.signature) === 1 && hashes.get(key) === attempt.receiptHash;
    });
    const cohort = preparations.slice(0, 5000);
    const planIds = [...new Set(cohort.flatMap(preparation => preparation.basketId ? [preparation.basketId] : []))];
    const plans = await this.db.trackedBasketPlan.findMany({ where: { id: { in: planIds } },
      select: { id: true, wallet: true, groupAddress: true, budgetMicro: true } });
    const conversionTruncated = preparations.length > 5000 || completed.length > 5000 || receipts.length > 5000;
    const conversion = conversionReport({ preparations: cohort, plans: new Map(plans.map(plan => [plan.id, plan])),
      completed: completedBaskets, attempts, verified, evidence, categories, collateralMint: this.network.collateralMint,
      truncated: conversionTruncated });
    const matchedFirstLeg = conversion.matched;
    const opportunityCoverage = summarizeOpportunityCoverage(historyRows.slice(0, 30_000).map(decodeObservation), historyRows.length > 30_000);
    const recoverySales = attempts.filter(attempt => attempt.kind === "reduce" &&
      evidence.get(receiptKey(attempt.wallet, attempt.market, attempt.signature))?.trade?.kind === "sell").length;
    const verifiedClaims = claims.slice(0, 5000).filter(claim =>
      signatureCounts.get(claim.signature) === 1 && evidence.get(receiptKey(claim.wallet, claim.market, claim.signature))?.claim);
    const feeRows = receipts.slice(0, 5000).filter(row =>
      signatureCounts.get(row.signature) === 1 && evidence.get(receiptKey(row.wallet, row.market, row.signature))?.trade &&
      row.protocolFeeMicro !== null && /^\d+$/.test(row.protocolFeeMicro));
    const protocolFees = feeRows.length ? musdc(feeRows.reduce((sum, row) => sum + BigInt(row.protocolFeeMicro!), 0n)) : null;
    const preparedFirstLeg = Math.min(preparations.length, 5000);
    const detail=body.group===undefined?null:typeof body.group==="string"?await this.history.history(body.group,window,360,true):(()=>{throw new CatalogRequestError("Group must be an address.",400);})();
    return {asOfUnix:now,window,marketObservations:observations,marketCoverage:"collected_observations_only",groups:groups.map(g=>({groupAddress:g.groupAddress,name:g.name,source:g.source,approvalStatus:g.approvalStatus,reasons:this.catalog.currentDecision(g,now)?.reasons??["unobserved"]})),groupHistory:detail,opportunityCoverage,
      activity:{...summarizeVerifiedActivity(verified,categories,this.network.collateralMint),
        recoverySales, claimTransactions: verifiedClaims.length, claimReason: "Finalized claims with matching verified receipts.",
        protocolFees, protocolFeesReason: feeRows.length ? "Verified protocol fee transfers with coverage count." : "No verified fee transfers were available.",
        protocolFeeSwapCount: feeRows.length,
        preparedFirstLeg, matchedFirstLeg, quoteToExecutionRate: preparedFirstLeg ? matchedFirstLeg / preparedFirstLeg : null,
        quoteToExecutionReason: preparedFirstLeg ? "Finalized first-leg swaps divided by hosted first-leg preparations in the report window." : "No hosted first-leg preparations in the report window.",
        conversionTruncated, conversionMissingPlan: conversion.missingPlan, conversion: conversion.rows,
        coverage:"latest_imported_receipts_all_time",truncated:receipts.length>5000,receiptsChecked:verified.length,completedBaskets:ACTIVITY_CATEGORIES.map(category=>({category,count:completedBaskets.filter(b=>(categories.get(b.wallet)??"unclassified")===category).length})),basketCoverage:"plans_within_loaded_receipt_evidence",planRecordsTruncated:completed.length>5000},classificationAudit:events.map(event => ({ ...event, at: event.at.toISOString() })),executionEnabled:false};
  }
  async classify(operator:string,body:Record<string,unknown>): Promise<ActivityClassification> {
    const {wallet,category,reason}=body;
    try{if(typeof wallet!=="string"||new PublicKey(wallet).toBase58()!==wallet)throw Error();}catch{throw new CatalogRequestError("Canonical wallet address required.",400);}
    if(typeof category!=="string"||!ACTIVITY_CATEGORIES.includes(category as ActivityCategory)||typeof reason!=="string"||!reason.trim()||reason.length>500)throw new CatalogRequestError("Choose an activity category and a reason of 1–500 characters.",400);
    const data={wallet:wallet as string,category:category as ActivityCategory,reason:reason.trim(),actor:operator};
    await this.writes.$transaction([this.writes.activityClassification.upsert({where:{wallet:data.wallet},create:data,update:data}),this.writes.activityClassificationEvent.create({data:{id:randomUUID(),...data}})]);
    return {wallet,category:data.category,classificationBasis:"operator_declaration",audited:true};
  }
}

type CompletionPlan = { wallet: string; budgetMicro: string; legs: string;
  attempts: Array<{ wallet: string; market: string; mint: string; signature: string; leg: number; kind: string; state: string; inputMicro: string; minimumMicro: string; receiptHash: string | null }> };

/**
 * A basket counts as complete only when every planned leg has one reconciled buy whose stored
 * receipt matches by checksum, identity, amount and floor. A journal state alone never counts.
 */
export function verifiedCompletion(evidence: ReadonlyMap<string, WalletReceipt>, hashes: ReadonlyMap<string, string>, signatureCounts: ReadonlyMap<string, number>) {
  return <T extends CompletionPlan>(plan: T): boolean => {
    const legs=JSON.parse(plan.legs) as Array<{market:string;mint:string}>;
    const buys = plan.attempts.filter(attempt => attempt.kind === "buy" && attempt.state === "reconciled");
    const count=legs.length;
    return supportedOutcomeCount(count) && new Set(legs.map(l=>l.market)).size===count && buys.length===count && commitmentFitsBudget(plan.budgetMicro,buys.slice(0,-1).map(a=>a.inputMicro),buys.at(-1)!.inputMicro) && new Set(buys.map(a=>a.leg)).size===count && buys.every(a=>{
      const k=receiptKey(a.wallet,a.market,a.signature),r=evidence.get(k);
      return a.wallet===plan.wallet && signatureCounts.get(a.signature)===1 && a.state==="reconciled" && legs[a.leg]?.market===a.market && legs[a.leg]?.mint===a.mint && !!r && hashes.get(k)===a.receiptHash && receiptMatchesManualPurchase(r,a);
    });
  };
}

function summarizeOpportunityCoverage(points: MarketHistoryPoint[], truncated: boolean): AnalyticsReport["opportunityCoverage"] {
  const rows = (["candidate", "reviewed"] as const).flatMap(cohort => (["no", "yes"] as const).flatMap(strategy =>
    PRESET_BUDGETS_MICRO.map(budget => ({ cohort, strategy, budgetMicro: budget.toString(), quotedSamples: 0,
      positiveWindows: 0, sampledPositiveSeconds: 0 }))));
  const groups = new Map<string, MarketHistoryPoint[]>();
  for (const point of points.reverse()) {
    const group = groups.get(point.groupAddress) ?? [];
    group.push(point);
    groups.set(point.groupAddress, group);
  }
  let groupsWithSamplingGaps = 0;
  for (const group of groups.values()) {
    if (group.some((point, index) => index > 0 && Math.floor(point.observedAtUnix / RECORDED_SPACING_SECONDS) - Math.floor(group[index - 1]!.observedAtUnix / RECORDED_SPACING_SECONDS) > 1)) {
      groupsWithSamplingGaps++;
    }
    const coverage = (point: MarketHistoryPoint) => point.reviewed && point.approvalStatus === "approved" ? "reviewed"
      : point.approvalStatus === "candidate" ? "candidate" : null;
    for (const cohort of ["candidate", "reviewed"] as const) {
      // Keep other observations in the timeline so review changes and missing quotes end windows.
      const summary = summarizeMarketHistory(group.map(point => coverage(point) === cohort ? point
        : { ...point, quote: null, presetQuotes: [], yesQuotes: [] }));
      for (const row of rows.filter(row => row.cohort === cohort)) {
        const budget = summary.strategyBudgets.find(item => item.strategy === row.strategy && item.budgetMicro === row.budgetMicro);
        row.quotedSamples += budget?.quotedSamples ?? 0;
        row.positiveWindows += budget?.positiveWindows ?? 0;
        row.sampledPositiveSeconds += budget?.sampledPositiveSeconds ?? 0;
      }
    }
  }
  const feeSensitivity: NonNullable<AnalyticsReport["opportunityCoverage"]["feeSensitivity"]> = [];
  for (const source of ["controlled_demo", "reviewed_external"] as const) {
    for (const feeBps of [0, 5, 10, 25]) {
      const output = (["no", "yes"] as const).flatMap(strategy => PRESET_BUDGETS_MICRO.map(budgetMicro => ({
        source, strategy, budgetMicro: budgetMicro.toString(), feeBps, quotedSamples: 0, positiveWindows: 0, sampledPositiveSeconds: 0,
      })));
      for (const group of groups.values()) {
        if (!group.some(point => point.source === source && point.reviewed)) continue;
        const applyFee = <T extends NonNullable<MarketHistoryPoint["quote"]>>(row: T): T => {
          if (row.protectedSurplusMicro === null || feeBps === 0) return row;
          if (!row.spendMicro) return { ...row, eligible: false, protectedSurplusMicro: null };
          const fee = (BigInt(row.spendMicro) * BigInt(feeBps) + 9999n) / 10000n;
          const remaining = BigInt(row.protectedSurplusMicro) - fee;
          return { ...row, protectedSurplusMicro: remaining.toString(), eligible: row.eligible && remaining > 0n };
        };
        const sensitivity = summarizeMarketHistory(group.map(point => point.source === source && point.reviewed && point.approvalStatus === "approved"
          ? { ...point, quote: point.quote ? applyFee(point.quote) : null, presetQuotes: point.presetQuotes?.map(applyFee), yesQuotes: point.yesQuotes?.map(applyFee) }
          : { ...point, quote: null, presetQuotes: [], yesQuotes: [] })).strategyBudgets;
        for (const row of output) {
          const stats = sensitivity.find(item => item.strategy === row.strategy && item.budgetMicro === row.budgetMicro);
          row.quotedSamples += stats?.quotedSamples ?? 0;
          row.positiveWindows += stats?.positiveWindows ?? 0;
          row.sampledPositiveSeconds += stats?.sampledPositiveSeconds ?? 0;
        }
      }
      feeSensitivity.push(...output);
    }
  }
  return { truncated, samples: points.length, groupsWithSamplingGaps, rows, feeSensitivity };
}
