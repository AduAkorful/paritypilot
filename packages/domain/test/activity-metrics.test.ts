import test from "node:test";
import assert from "node:assert/strict";
import { summarizeVerifiedActivity } from "../src/activity-metrics.js";
import type { WalletReceipt } from "../src/ledger.js";
const receipt=(signature:string,wallet="w"):WalletReceipt=>({cluster:"devnet",programId:"p",collateralMint:"c",wallet,market:"m",signature,slot:"1",transactionIndex:0,finality:"finalized",outcome:"success",walletFeeLamports:"5000",balances:[{account:"cash",mint:"c",decimals:6,preMicro:"900719925474099300",postMicro:"0"},{account:"n",mint:"n",decimals:6,preMicro:"0",postMicro:"20"}],trade:{kind:"buy",mint:"n",quantityMicro:"20",collateralMicro:"900719925474099300"}});
test("verified activity deduplicates signatures, uses exact units, excludes transfers and keeps usage categories separate",()=>{
 const r=receipt("swap"),external=receipt("other","external"),transfer={...receipt("faucet"),trade:null};
 const s=summarizeVerifiedActivity([r,r,external,transfer],new Map([["w","operator_test"]]),"c");
 assert.equal(s.categories[0]?.swapTransactions,1);assert.equal(s.categories[0]?.collateralExchanged.amount,900719925474099300n);assert.equal(s.categories[3]?.swapTransactions,1);assert.equal(s.categories[2]?.swapTransactions,0);assert.equal(s.nonSwapTransactions,1);assert.equal(s.walletsArePeople,false);assert.equal(s.claimTransactions,null);assert.equal(s.protocolFees,null);
});
test("conflicting cross-view transactions cannot inflate metrics and invalid swap deltas are rejected",()=>{
 const r=receipt("swap");assert.equal(summarizeVerifiedActivity([r,{...r,market:"other"}],new Map(),"c").excludedAmbiguousTransactions,1);
 assert.throws(()=>summarizeVerifiedActivity([{...r,trade:{...r.trade!,collateralMicro:"1"}}],new Map(),"c"));
});
