import { reviewQuoteFixture } from "./quote-fixture.js";
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { once } from "node:events";
import { Keypair } from "@solana/web3.js";
import { DEVNET_MUSDC_MINT, PREDICT_PROGRAM_ID } from "@paritypilot/protocol";
import type { MarketAccount } from "@pm-amm/sdk";
import type { ObservedGroup } from "@paritypilot/domain";
import { CatalogService } from "../../src/catalog/service.js";
import { MemoryCatalogStore } from "../../src/catalog/store.js";
import { SizeAnalysisService } from "../../src/catalog/size-analysis.js";
import { createCatalogHandler } from "../../src/server.js";
const { BN }=createRequire(import.meta.url)("@anchor-lang/core") as typeof import("@anchor-lang/core");
const network={cluster:"devnet",rpcUrl:"http://127.0.0.1:8899",programId:PREDICT_PROGRAM_ID,collateralMint:DEVNET_MUSDC_MINT};
const key=()=>Keypair.generate().publicKey.toBase58();
async function fixture(){
 let now=100000;const address=key(),catalog=new CatalogService(new MemoryCatalogStore(),network,"memory");
 const group:ObservedGroup={groupAddress:address,programId:PREDICT_PROGRAM_ID,authority:key(),groupId:"1",name:"Synthetic fixture",startUnix:now-100,endUnix:now+3600,resolved:false,winningLeg:255,slot:"42",observedAtUnix:now,legs:[0,1,2].map(i=>({address:key(),groupAddress:address,collateralMint:DEVNET_MUSDC_MINT,endUnix:now+3600,resolved:false,label:`Leg ${i}`}))};
 await catalog.applyRead([group],now,false,[reviewQuoteFixture(group)]);
 const fixed=(n:number)=>new BN(BigInt(Math.floor(n*2**48)).toString()), lZero=1000000,reserve=lZero*Math.sqrt(3600)/Math.sqrt(2*Math.PI);
 const market={endTs:new BN(group.endUnix),lastAccrualTs:new BN(now),lZero:fixed(lZero),totalLpShares:fixed(1),reserveYes:fixed(reserve),reserveNo:fixed(reserve),resolved:false,winningSide:0} as MarketAccount;
 let calls=0;const reader=async()=>{calls++;return{group,markets:[market,market,market]};};
 const service=new SizeAnalysisService(catalog,network,reader,()=>now);
 const approve=()=>catalog.decide({groupAddress:address,status:"approved",actor:"fixture",nowUnix:now,rulesNote:"Fixture rules",riskNote:"Test only",reviewEvidence:{authority:group.authority,deadlineUnix:group.endUnix,outcomes:group.legs.map(l=>({legAddress:l.address,definition:l.label})),normalResolution:"One fixture wins",settlementEvidence:"Fixture",cancellationRules:"Fixture cancellation",rulesSource:"https://example.com/fixture"}});
 return{address,catalog,group,market,service,reader,approve,calls:()=>calls,advance:(n:number)=>{now+=n;}};
}
test("size analysis uses actual fee-aware helper and requires fresh reviewed market",async()=>{
 const f=await fixture();await assert.rejects(f.service.analyze(f.address,[5000000n],100,"yes"),/approved/);assert.equal(f.calls(),0);
 await f.approve();const yes=await f.service.analyze(f.address,[5000000n,10000000n],100,"yes");assert.equal(yes.executionEnabled,false);assert.equal(yes.simulated,false);assert.equal(yes.scenarios.length,3);assert.equal(yes.scenarios[0]?.coverage,"bounded_equal_quantity");assert.ok(yes.scenarios[0]?.allocations?.every(l=>BigInt(l.minimumOutputMicro)<=BigInt(l.expectedOutputMicro)));
 const no=await f.service.analyze(f.address,[5000000n,10000000n],100,"no");assert.equal(no.scenarios.length,3);assert.ok(no.scenarios.every(s=>s.status==="estimate" && BigInt(s.inputMicro!)<=BigInt(s.budgetMicro)));assert.equal(no.scenarios[0]?.budgetMicro,"5000000");
 const stricter=await f.service.analyze(f.address,[5000000n],0,"yes");assert.ok(BigInt(stricter.scenarios[0]!.baseline!.protectedPayoutMicro)>=BigInt(yes.scenarios[0]!.baseline!.protectedPayoutMicro));
 f.advance(6);const expiredDisplay=await f.service.analyze(f.address,[5000000n],100,"yes");
 assert.equal(expiredDisplay.validUntilUnix,100000+5);assert.ok(expiredDisplay.validUntilUnix<100006);
});
test("market identity changes, revoked approval, and unbounded slippage fail closed",async()=>{
 const f=await fixture();await f.approve();await assert.rejects(f.service.analyze(f.address,[5000000n],101,"yes"),/Slippage/);
 f.group.legs[0]!.collateralMint=key();await assert.rejects(f.service.analyze(f.address,[5000000n],100,"yes"),/integrity/);
 const g=await fixture();await g.approve();const changing=new SizeAnalysisService(g.catalog,network,async()=>{await g.catalog.decide({groupAddress:g.address,status:"suspended",actor:"fixture",nowUnix:100000,rulesNote:"",riskNote:"fixture"});return g.reader();},()=>100000);
 await assert.rejects(changing.analyze(g.address,[5000000n],100,"yes"),/approval changed/);
});
test("public endpoint rejects malformed budgets and controls expensive concurrency",async()=>{
 const f=await fixture();let calls=0,release:()=>void=()=>{};const paused=new Promise<void>(r=>{release=r;});
 const server=createServer(createCatalogHandler({service:f.catalog,cluster:"devnet",auth:null,isOperator:()=>false,refresh:async()=>{},sizeAnalysis:async (_g,b,s,t)=>{calls++;await paused;return{budgets:b.map(String),slippageBps:s,strategy:t,executionEnabled:false};}}));
 server.listen(0,"127.0.0.1");await once(server,"listening");const bound=server.address();if(!bound||typeof bound==='string')throw Error();const origin=`http://127.0.0.1:${bound.port}/catalog/${f.address}/size-analysis`;
 try{
  assert.equal((await fetch(origin+"?budget=100000001&slippageBps=100&strategy=yes")).status,400);
  assert.equal((await fetch(origin+"?budget=5&budget=5&slippageBps=100&strategy=yes")).status,400);
  assert.equal((await fetch(origin+"?budget=5&slippageBps=101&strategy=yes")).status,400);assert.equal(calls,0);
  assert.equal((await fetch(origin+"?budget=5&slippageBps=100&strategy=no&compare=1&compare=1")).status,400);
  const first=fetch(origin+"?budget=5000000&slippageBps=100&strategy=yes");while(calls===0)await new Promise(r=>setTimeout(r,5));
  assert.equal((await fetch(origin+"?budget=5000000&slippageBps=100&strategy=yes")).status,503);release();assert.equal((await first).status,200);assert.equal(calls,1);
 }finally{release();server.close();await once(server,"close");}
});

test("the refresh publisher makes the same observation quotable at all three scanner presets", async () => {
  const f = await fixture();
  const { ScannerQuotes } = await import("../../src/catalog/scanner-quotes.js");
  const { routeCatalog } = await import("../../src/catalog/http.js");
  const { quoteGroupMarkets } = await import("@paritypilot/protocol/quotes");
  const fixed = (value: number) => new BN(BigInt(Math.floor(value * 2 ** 48)).toString());
  const liquidity = 10_000_000;
  const depth = liquidity * Math.sqrt(3600);
  const market = {
    ...f.market, startTs: new BN(f.group.startUnix), lZero: fixed(liquidity),
    reserveYes: fixed(depth * 0.1978), reserveNo: fixed(depth * 0.6978),
  };
  const row = { group: f.group, markets: [market, market, market] };
  const now = f.group.observedAtUnix;
  const quote = { ...quoteGroupMarkets(row.markets, now), observationSlot: f.group.slot };
  const scanner = new ScannerQuotes();
  await scanner.publish(f.catalog, { groups: [f.group], rows: [row], quotes: [{ groupAddress: f.address, quote }] }, now);
  await f.approve();
  f.catalog.noteAttempt(now, false, null);
  for (const budget of [5_000_000n, 10_000_000n, 25_000_000n]) {
    const response = await routeCatalog({
      method: "GET", path: "/catalog", body: {}, operator: null, cluster: "devnet", service: f.catalog, isOperator: () => false,
      nowUnix: now, refresh: async () => {}, budgetMicro: budget,
      quoteAtBudget: (record, amount, observedAt) => scanner.quote(record, amount, observedAt),
    });
    const body = response.body as import("@paritypilot/domain").ScannerCatalog;
    assert.equal(body.protectedRanking[0]?.budgetMicro, budget.toString());
    const row = body.protectedRanking[0]!;
    assert.equal(row.slot, f.group.slot);
    assert.equal(BigInt(row.protectedPayoutMicro!) - BigInt(row.spendMicro!), BigInt(row.protectedSurplusMicro!));
  }
});

test("paired sizing uses one reviewed observation and keeps the primary response compatible", async () => {
  const f = await fixture();
  await f.approve();
  const paired = await f.service.analyze(f.address, [5_000_000n, 25_000_000n], 100, "no", true);
  assert.equal(f.calls(), 1);
  assert.equal(paired.slot, f.group.slot);
  assert.deepEqual(paired.scenarios.map(s => [s.strategy, s.budgetMicro]), [["no", "5000000"], ["no", "25000000"], ["no", "10000000"]]);
  assert.deepEqual(paired.comparison?.scenarios.map(s => [s.strategy, s.budgetMicro]), [["yes", "5000000"], ["yes", "25000000"]]);
  assert.equal(paired.executionEnabled, false);
  assert.equal((await f.service.analyze(f.address, [5_000_000n], 100, "no")).comparison, undefined);
});

test("combined market sizing returns the exact supplied group and leg snapshot", async () => {
  const f = await fixture();
  const observed = await f.reader();
  const { ScannerQuotes } = await import("../../src/catalog/scanner-quotes.js");
  const { routeCatalog } = await import("../../src/catalog/http.js");
  const scanner = new ScannerQuotes();
  scanner.replace([observed]);
  await f.approve();
  f.catalog.noteAttempt(f.group.observedAtUnix, false, null);

  let receivedSnapshot: unknown;
  const response = await routeCatalog({
    method: "GET", path: `/catalog/${f.address}/size-view`, body: {}, operator: null, cluster: "devnet", service: f.catalog,
    isOperator: () => false, nowUnix: f.group.observedAtUnix, refresh: async () => {}, budgetMicro: 5_000_000n,
    quoteAtBudget: (record, budget, now, strategy) => scanner.quote(record, budget, now, strategy),
    marketSnapshot: () => observed,
    sizeAnalysis: (group, budgets, slippage, strategy, compare, snapshot) => {
      receivedSnapshot = snapshot;
      return f.service.analyze(group, budgets, slippage, strategy, compare, snapshot);
    },
    sizeView: { budgetMicro: 5_000_000n, slippageBps: 100, strategy: "yes", compare: true },
  });
  assert.equal(response.status, 200);
  const body = response.body as { market: { slot: string; observedAtUnix: number; quoteValidUntilUnix: number | null; strategy?: string }; sizing: { slot: string; observedAtUnix: number; validUntilUnix: number; strategy: string; comparison?: unknown } };
  assert.equal(receivedSnapshot, observed);
  assert.equal(f.calls(), 1, "combined analysis must not issue a second chain read");
  assert.equal(body.market.strategy, "yes");
  assert.equal(body.market.slot, body.sizing.slot);
  assert.equal(body.market.observedAtUnix, body.sizing.observedAtUnix);
  assert.equal(body.market.quoteValidUntilUnix, body.sizing.validUntilUnix);
  assert.equal(body.sizing.strategy, "yes");
  assert.ok(body.sizing.comparison);
});

test("past-market price batch preserves request order and rejects duplicate groups", async () => {
  const groups = [key(), key()];
  const calls: string[] = [];
  const server = createServer(createCatalogHandler({
    service: new CatalogService(new MemoryCatalogStore(), network, "memory"), cluster: "devnet", auth: null, isOperator: () => false,
    refresh: async () => {},
    intelligence: {
      history: async () => null,
      lastRecordedPrices: async group => { calls.push(group); return { groupAddress: group, cutoffUnix: 100, price: null }; },
      report: async () => null, classify: async () => null,
    },
  }));
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const bound = server.address(); if (!bound || typeof bound === "string") throw Error();
  const origin = `http://127.0.0.1:${bound.port}/catalog/last-recorded-prices`;
  try {
    const result = await fetch(`${origin}?group=${groups[0]}&group=${groups[1]}`);
    assert.equal(result.status, 200);
    const body = await result.json() as { prices: Array<{ groupAddress: string }> };
    assert.deepEqual(body.prices.map(item => item.groupAddress), groups);
    assert.deepEqual(calls, groups);
    assert.equal((await fetch(`${origin}?group=${groups[0]}&group=${groups[0]}`)).status, 400);
  } finally { server.close(); await once(server, "close"); }
});
