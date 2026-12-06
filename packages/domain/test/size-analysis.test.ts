import test from "node:test";
import assert from "node:assert/strict";
import { compareBasketSizes } from "../src/size-analysis.js";
import type { LegQuoter } from "../src/surplus.js";
const q: LegQuoter = (leg,input) => ({ok:true,quote:{input,expectedOutput:input*(leg===1?4n:5n),minimumOutput:input*(leg===1?3n:4n),fee:0n}});
test("YES normal outcome uses the lowest leg payout, preserving remainder and negative or positive surplus",()=>{
 const [r]=compareBasketSizes(()=>q,3,[10n],"yes",100,100);
 assert.equal(r?.baseline?.inputMicro,"10");assert.equal(r?.baseline?.protectedSurplusMicro,"-1");assert.equal(r?.inputMicro,"10");assert.equal(r?.protectedPayoutMicro,"12");assert.equal(r?.protectedSurplusMicro,"2");assert.equal(r?.coverage,"exhaustive_equal_quantity");
});
test("comparison bounds inputs, refuses stale/future observations and keeps failed leg unavailable",()=>{
 for(const budgets of [[],[0n],[3n,3n],[100000001n], [3n,4n,5n,6n,7n]])assert.throws(()=>compareBasketSizes(()=>q,3,budgets,"yes",100,100));
 assert.throws(()=>compareBasketSizes(()=>q,3,[10n],"yes",100,106));assert.throws(()=>compareBasketSizes(()=>q,3,[10n],"yes",101,100));
 const bad:LegQuoter=()=>({ok:false,reason:"unquotable"});assert.equal(compareBasketSizes(()=>bad,3,[10n],"yes",100,100)[0]?.status,"unavailable");
});
test("NO analysis ranks each scenario with protected payouts and reports bounded sizing",()=>{
 const result=compareBasketSizes(()=>q,3,[1000000n,2000000n],"no",100,100);assert.equal(result.length,2);assert.ok(result.every(r=>r.status==="estimate"&&r.coverage==="bounded"));assert.notEqual(result[0]?.budgetMicro,result[1]?.budgetMicro);
});
test("best tested scenario uses positive protected surplus rather than the optimistic figure",async()=>{
 const {bestTestedScenario}=await import("../src/size-analysis.js");
 const base={strategy:"yes" as const,status:"estimate" as const};
 const winner=bestTestedScenario([{...base,budgetMicro:"10",protectedSurplusMicro:"3",optimisticSurplusMicro:"999"},{...base,budgetMicro:"20",protectedSurplusMicro:"4",optimisticSurplusMicro:"5"},{...base,budgetMicro:"30",protectedSurplusMicro:"-1",optimisticSurplusMicro:"1000"}]);
 assert.equal(winner?.budgetMicro,"20");assert.equal(bestTestedScenario([{...base,budgetMicro:"10",protectedSurplusMicro:"0"}]),null);
});

test("quote failures in optimization retain only a separately verified equal-spend baseline",()=>{
 const flaky:LegQuoter=(leg,input)=> input===4n||input===3n ? q(leg,input) : {ok:false,reason:"unquotable"};
 const r=compareBasketSizes(()=>flaky,3,[10n],"yes",100,100)[0]!;
 assert.equal(r.status,"estimate");assert.equal(r.coverage,"equal_spend_only");assert.equal(r.protectedSurplusMicro,"-1");assert.ok(r.optimizationNote);
});
test("bounded YES search never worsens the independently evaluated baseline",()=>{
 const r=compareBasketSizes(()=>q,3,[1000000n],"yes",100,100)[0]!;
 assert.equal(r.coverage,"bounded_equal_quantity");assert.ok(BigInt(r.protectedSurplusMicro!)>=BigInt(r.baseline!.protectedSurplusMicro));assert.ok(BigInt(r.inputMicro!)<=1000000n);
});

test("small YES budgets match an exhaustive allocation oracle for monotonic integer quotes",()=>{
 for(let budget=3n;budget<=18n;budget++){
  let best:bigint|null=null;
  for(let a=1n;a<=budget;a++)for(let b=1n;b<=budget-a;b++)for(let c=1n;c<=budget-a-b;c++){
   const payout=[4n*a,3n*b,4n*c].reduce((x,y)=>x<y?x:y), surplus=payout-a-b-c;
   if(best===null||surplus>best)best=surplus;
  }
  const r=compareBasketSizes(()=>q,3,[budget],"yes",100,100)[0]!;
  assert.equal(r.coverage,"exhaustive_equal_quantity");assert.equal(BigInt(r.protectedSurplusMicro!),best,`budget ${budget}`);
 }
});

test("YES resume retains finalized spend and output and only requotes missing legs", () => {
  const committed = [{ input: 5n, minimumOutput: 8n, expectedOutput: 8n, fee: 0n }];
  const quoter: LegQuoter = (leg, input) => {
    assert.notEqual(leg, 0);
    return { ok: true, quote: { input, expectedOutput: input * 8n, minimumOutput: input * 8n, fee: 0n } };
  };
  const [quote] = compareBasketSizes(()=>quoter,3,[10n], "yes", 100, 100, committed);
  assert.equal(quote?.inputMicro, "7");
  assert.equal(quote?.protectedPayoutMicro, "8");
  assert.equal(quote?.protectedSurplusMicro, "1");
  const [blocked] = compareBasketSizes(()=>quoter,3,[10n], "yes", 100, 100,
    [{ ...committed[0]!, expectedOutput: 4n, minimumOutput: 4n }]);
  assert.ok(BigInt(blocked?.protectedSurplusMicro ?? "0") <= 0n);
});
