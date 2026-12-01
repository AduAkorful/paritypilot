import { createHash, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { REGULAR_CUTOFF_SECONDS } from "@paritypilot/domain";
import type { CatalogService } from "../catalog/service.js";
const QUALITY_REASONS = new Set(["wrong_program","wrong_collateral","leg_count","duplicate_leg","missing_leg","leg_group_mismatch","expiry_inconsistent","resolution_inconsistent","structure_changed","account_missing"]);
/** Runs after a successful catalog refresh; persistent event keys deduplicate across workers/restarts. */
export class TrackedMarketAlerts {
  constructor(private readonly db:PrismaClient, private readonly catalog:CatalogService) {}
  async run(nowUnix:number) {
    if(!Number.isSafeInteger(nowUnix)||nowUnix<0||this.catalog.health.tradingSuspended)throw Error("A healthy refresh and valid time are required");
    const records=new Map((await this.catalog.list()).map(r=>[r.groupAddress,r]));
    let cursor:string|undefined,scanned=0,created=0;
    for(;;){
      const plans=await this.db.trackedBasketPlan.findMany({orderBy:{id:"asc"},take:500,...(cursor?{cursor:{id:cursor},skip:1}:{}),select:{id:true,wallet:true,groupAddress:true}});
      for(const plan of plans){
        scanned++;const record=records.get(plan.groupAddress);if(!record?.observation)continue;
        const decision=this.catalog.currentDecision(record,nowUnix);if(!decision)continue;
        const end=record.observation.endUnix, cutoff=decision.lane==="short_expiry_demo"?end:end-REGULAR_CUTOFF_SECONDS;
        if(decision.integrityOk && !decision.reasons.includes("stale_snapshot") && !record.observation.resolved && !record.observation.legs.some(l=>l.resolved) && nowUnix>=cutoff-3600 && nowUnix<cutoff && nowUnix>=record.observation.startUnix){
          const key=`cutoff:${plan.groupAddress}:${cutoff}`;
          created+=await this.insertOptional(plan.wallet,"cutoffAlerts",key,"market_cutoff","Market cutoff approaching","A group in your tracked baskets reaches its trading cutoff within one hour. Review the current market status.",`/progress?id=${plan.id}&group=${plan.groupAddress}`);
        }
        const reasons=decision.reasons.filter(r=>QUALITY_REASONS.has(r) && (!decision.reasons.includes("stale_snapshot") || r==="account_missing")).sort();
        if(reasons.length){
          const digest=createHash("sha256").update(JSON.stringify([decision.fingerprint,reasons])).digest("hex");
          const key=`quality:${plan.groupAddress}:${Math.floor(nowUnix/86400)}:${digest}`;
          created+=await this.insertOptional(plan.wallet,"qualityAlerts",key,"market_quality","Tracked market needs review",`A tracked group has an integrity warning: ${reasons.join(", ").replaceAll("_"," ")}. Review current details.`,`/progress?id=${plan.id}&group=${plan.groupAddress}`);
        }
      }
      if(plans.length<500)break;cursor=plans.at(-1)!.id;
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
