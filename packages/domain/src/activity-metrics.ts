import { projectWalletLedger, type WalletReceipt } from "./ledger.js";
import { musdc } from "./surplus.js";
export const ACTIVITY_CATEGORIES = ["operator_test", "guided_demo", "independent", "unclassified"] as const;
export type ActivityCategory = typeof ACTIVITY_CATEGORIES[number];
/** Input receipts already passed protocol verification and immutable-storage checksum checks. */
export function summarizeVerifiedActivity(receipts: readonly WalletReceipt[], categories: ReadonlyMap<string, ActivityCategory>, collateralMint: string) {
  const transactions=new Map<string,WalletReceipt[]>();
  for(const r of receipts){const rows=transactions.get(r.signature)??[];rows.push(r);transactions.set(r.signature,rows);}
  const buckets=Object.fromEntries(ACTIVITY_CATEGORIES.map(c=>[c,{swapTransactions:0,failedTransactions:0,collateralExchangedMicro:0n,wallets:new Set<string>()}])) as Record<ActivityCategory,{swapTransactions:number;failedTransactions:number;collateralExchangedMicro:bigint;wallets:Set<string>}>;
  let excludedAmbiguous=0,nonSwapTransactions=0;
  for(const rows of transactions.values()){
    const first=rows[0]!;
    if(rows.some(r=>JSON.stringify(r)!==JSON.stringify(first))){excludedAmbiguous++;continue;}
    projectWalletLedger([first],first.wallet,collateralMint);
    const bucket=buckets[categories.get(first.wallet)??"unclassified"];
    if(first.outcome==="failed"){bucket.failedTransactions++;continue;}
    if(!first.trade){nonSwapTransactions++;continue;}
    bucket.swapTransactions++;bucket.collateralExchangedMicro+=BigInt(first.trade.collateralMicro);bucket.wallets.add(first.wallet);
  }
  return {categories:ACTIVITY_CATEGORIES.map(category=>({category,swapTransactions:buckets[category].swapTransactions,failedTransactions:buckets[category].failedTransactions,collateralExchanged:musdc(buckets[category].collateralExchangedMicro),distinctSwapWalletAddresses:buckets[category].wallets.size})),excludedAmbiguousTransactions:excludedAmbiguous,nonSwapTransactions,protocolFees:null,protocolFeesReason:"Receipt schema does not record independently verified protocol fee transfers.",claimTransactions:null,claimReason:"This activity report does not aggregate verified claim receipts.",quoteToExecutionRate:null,quoteToExecutionReason:"No matched quote-event cohort has been recorded.",classificationBasis:"current_operator_declarations",walletsArePeople:false};
}
