import { createHash, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { REGULAR_CUTOFF_SECONDS } from "@paritypilot/domain";
import type { CatalogService } from "../catalog/service.js";
import type { GroupQuote } from "@paritypilot/domain";
type OpportunityQuote = (record: Awaited<ReturnType<CatalogService["get"]>> & {}, budget: bigint, nowUnix: number, strategy?: "yes" | "no") => GroupQuote | null;
const QUALITY_REASONS = new Set(["wrong_program","wrong_collateral","leg_count","duplicate_leg","missing_leg","leg_group_mismatch","expiry_inconsistent","resolution_inconsistent","structure_changed","account_missing"]);
/** Runs after a successful catalog refresh; persistent event keys deduplicate across workers/restarts. */
export class TrackedMarketAlerts {
  constructor(private readonly db:PrismaClient, private readonly catalog:CatalogService, private readonly quote?: OpportunityQuote) {}
  async run(nowUnix:number) {
    if(!Number.isSafeInteger(nowUnix)||nowUnix<0||this.catalog.health.tradingSuspended)throw Error("A healthy refresh and valid time are required");
    const records=new Map((await this.catalog.list()).map(r=>[r.groupAddress,r]));
    let cursor:string|undefined,scanned=0,created=0;
    for(;;){
      const plans=await this.db.trackedBasketPlan.findMany({orderBy:{id:"asc"},take:500,...(cursor?{cursor:{id:cursor},skip:1}:{}),select:{id:true,wallet:true,groupAddress:true,browserScope:true}});
      for(const plan of plans){
        scanned++;const record=records.get(plan.groupAddress);if(!record?.observation)continue;
        const decision=this.catalog.currentDecision(record,nowUnix);if(!decision)continue;
        const end=record.observation.endUnix, cutoff=decision.lane==="short_expiry_demo"?end:end-REGULAR_CUTOFF_SECONDS;
        if(decision.integrityOk && !decision.reasons.includes("stale_snapshot") && !record.observation.resolved && !record.observation.legs.some(l=>l.resolved) && nowUnix>=cutoff-3600 && nowUnix<cutoff && nowUnix>=record.observation.startUnix){
          const key=`cutoff:${plan.groupAddress}:${cutoff}`;
          created+=await this.insertOptional(plan.browserScope ? `browser:${plan.browserScope}` : plan.wallet,"cutoffAlerts",key,"market_cutoff","Market cutoff approaching","A group in your tracked baskets reaches its trading cutoff within one hour. Review the current market status.",`/progress?id=${plan.id}&group=${plan.groupAddress}`);
        }
        const reasons=decision.reasons.filter(r=>QUALITY_REASONS.has(r) && (!decision.reasons.includes("stale_snapshot") || r==="account_missing")).sort();
        if(reasons.length){
          const digest=createHash("sha256").update(JSON.stringify([decision.fingerprint,reasons])).digest("hex");
          const key=`quality:${plan.groupAddress}:${Math.floor(nowUnix/86400)}:${digest}`;
          created+=await this.insertOptional(plan.browserScope ? `browser:${plan.browserScope}` : plan.wallet,"qualityAlerts",key,"market_quality","Tracked market needs review",`A tracked group has an integrity warning: ${reasons.join(", ").replaceAll("_"," ")}. Review current details.`,`/progress?id=${plan.id}&group=${plan.groupAddress}`);
        }
      }
      if(plans.length<500)break;cursor=plans.at(-1)!.id;
    }
    const opportunities = this.quote ? await this.runOpportunities(records, nowUnix) : { scanned: 0, created: 0 };
    return {scanned: scanned + opportunities.scanned,created: created + opportunities.created};
  }
  private async runOpportunities(records: Map<string, NonNullable<Awaited<ReturnType<CatalogService["get"]>>>>, nowUnix: number) {
    const preferences = await this.db.walletAlertPreference.findMany({where:{opportunityBudgetMicro:{not:null},minimumSurplusMicro:{not:null}},select:{wallet:true,opportunityBudgetMicro:true,minimumSurplusMicro:true,opportunityStrategy:true}});
    let scanned=0,created=0;
    for(const pref of preferences) for(const record of records.values()) {
      const observation=record.observation;
      if(!observation || record.approvalStatus!=="approved" || !record.approvedFingerprint || observation.resolved || observation.legs.some(leg=>leg.resolved) || nowUnix<observation.startUnix || nowUnix>=observation.endUnix) continue;
      const decision=this.catalog.currentDecision(record,nowUnix);
      if(!decision?.integrityOk || decision.reasons.includes("stale_snapshot")) continue;
      const budget=BigInt(pref.opportunityBudgetMicro!),threshold=BigInt(pref.minimumSurplusMicro!);
      const strategy = pref.opportunityStrategy;
      let sides: ReadonlyArray<"yes" | "no"> = strategy === "both" ? ["no", "yes"] as const : [strategy === "yes" ? "yes" : "no"] as const;
      if (sides.includes("yes")) {
        const reviews = await this.catalog.approvals(record.groupAddress);
        const review = [...reviews].reverse().find(a => a.newStatus === "approved" && a.fingerprint === record.approvedFingerprint);
        if (review?.reviewEvidence?.resolutionModel !== "exactly_one_yes_all_no_on_cancellation") {
          if (strategy === "yes") continue;
          sides = ["no"];
        }
      }
      const observedQuotes = sides.map(side => ({ side, quote: this.quote!(record, budget, nowUnix, side) }));
      scanned++;
      const fresh = observedQuotes.filter(({ quote }) => quote && quote.quotedAtUnix === observation.observedAtUnix &&
        quote.observationSlot === observation.slot && nowUnix >= quote.quotedAtUnix && nowUnix - quote.quotedAtUnix <= 5);
      const match = fresh.reduce<typeof fresh[number] | null>((best, row) => {
        if (!row.quote?.eligible || BigInt(row.quote.protectedSurplusMicro ?? "0") < threshold) return best;
        return !best || BigInt(row.quote.protectedSurplusMicro!) > BigInt(best.quote!.protectedSurplusMicro!) ? row : best;
      }, null);
      if (!match) {
        if (fresh.length !== sides.length || fresh.some(({ quote }) => quote?.protectedSurplusMicro === null && quote.reason !== "non_positive_surplus")) continue;
        await this.db.opportunityAlertState.upsert({where:{wallet_groupAddress_budgetMicro:{wallet:pref.wallet,groupAddress:record.groupAddress,budgetMicro:budget.toString()}},create:{wallet:pref.wallet,groupAddress:record.groupAddress,budgetMicro:budget.toString(),armed:true},update:{armed:true}});
        continue;
      }
      const quote = match.quote!;
      const href = `/size/${record.groupAddress}?budget=${budget}&strategy=${match.side}`;
      const result=await this.db.$transaction(async tx=>{
        await tx.$executeRaw`INSERT INTO "OpportunityAlertState" ("wallet","groupAddress","budgetMicro","armed","updatedAt") VALUES (${pref.wallet},${record.groupAddress},${budget.toString()},TRUE,CURRENT_TIMESTAMP) ON CONFLICT ("wallet","groupAddress","budgetMicro") DO NOTHING`;
        const state=await tx.$queryRaw<Array<{armed:boolean}>>`SELECT "armed" FROM "OpportunityAlertState" WHERE "wallet"=${pref.wallet} AND "groupAddress"=${record.groupAddress} AND "budgetMicro"=${budget.toString()} FOR UPDATE`;
        if(!state[0]?.armed) return 0;
        const eventKey=`opportunity:${record.groupAddress}:${budget}:${Math.floor(nowUnix/3600)}`;
        const inserted=await tx.$executeRaw`INSERT INTO "WalletNotification" ("id","wallet","eventKey","kind","severity","title","message","href","createdAt") VALUES (${randomUUID()},${pref.wallet},${eventKey},'opportunity_quote','info','A basket meets your saved threshold',${`A fresh three-market quote at ${Number(budget)/1_000_000} mUSDC meets your protected-surplus setting.`},${href},CURRENT_TIMESTAMP) ON CONFLICT ("wallet","eventKey") DO NOTHING`;
        if(inserted>0){
          const subscriptions=await tx.walletPushSubscription.findMany({where:{wallet:pref.wallet},select:{id:true}});
          const expiresAt=new Date((quote.quotedAtUnix+5)*1000);
          await tx.pushDelivery.createMany({data:subscriptions.map(subscription=>({id:randomUUID(),subscriptionId:subscription.id,eventKey,payload:JSON.stringify({title:"A market opportunity is available",body:"A saved market condition is currently met. Open ParityPilot to review the latest quote.",href}),expiresAt})) ,skipDuplicates:true});
        }
        await tx.opportunityAlertState.update({where:{wallet_groupAddress_budgetMicro:{wallet:pref.wallet,groupAddress:record.groupAddress,budgetMicro:budget.toString()}},data:{armed:false}});
        return inserted;
      });
      created+=result;
    }
    return {scanned,created};
  }
  private insertOptional(wallet:string,preference:"cutoffAlerts"|"qualityAlerts",eventKey:string,kind:string,title:string,message:string,href:string) {
    const id=randomUUID();
    // Check preferences in the same statement as insertion; mandatory alerts use a different path.
    return preference==="cutoffAlerts" ? this.db.$executeRaw`
      INSERT INTO "WalletNotification" ("id","wallet","eventKey","kind","severity","title","message","href","createdAt")
      SELECT ${id},${wallet},${eventKey},${kind},'warning',${title},${message},${href},CURRENT_TIMESTAMP
      WHERE COALESCE((SELECT "cutoffAlerts" FROM "WalletAlertPreference" WHERE "wallet"=${wallet}),true)
      ON CONFLICT ("wallet","eventKey") DO NOTHING` : this.db.$executeRaw`
      INSERT INTO "WalletNotification" ("id","wallet","eventKey","kind","severity","title","message","href","createdAt")
      SELECT ${id},${wallet},${eventKey},${kind},'warning',${title},${message},${href},CURRENT_TIMESTAMP
      WHERE COALESCE((SELECT "qualityAlerts" FROM "WalletAlertPreference" WHERE "wallet"=${wallet}),true)
      ON CONFLICT ("wallet","eventKey") DO NOTHING`;
  }
}
