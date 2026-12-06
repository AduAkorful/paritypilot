import { openDatabase } from "../../src/db.js";
import test from "node:test";
import assert from "node:assert/strict";
import { createHash, createPrivateKey, randomUUID, sign } from "node:crypto";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { once } from "node:events";
import { PrismaClient } from "@prisma/client";
import { Keypair } from "@solana/web3.js";
import { DEVNET_MUSDC_MINT, PREDICT_PROGRAM_ID } from "@paritypilot/protocol";
import type { GroupQuote, MarketHistoryPoint, ObservedGroup, WalletReceipt } from "@paritypilot/domain";
import { CatalogService } from "../../src/catalog/service.js";
import { PrismaCatalogStore } from "../../src/catalog/prisma-store.js";
import { PortfolioLedger } from "../../src/portfolio/service.js";
import { createCatalogHandler } from "../../src/server.js";
import { OperatorAuth, PrismaChallengeStore, bodyDigest, challengeMessage } from "../../src/operator-auth/auth.js";
import { MarketIntelligence } from "../../src/intelligence/history.js";
import { IntelligenceAnalytics } from "../../src/intelligence/analytics.js";
import { PublicMetrics } from "../../src/intelligence/public.js";
const { BN } = createRequire(import.meta.url)("@anchor-lang/core") as typeof import("@anchor-lang/core");
const url=process.env.PARITY_TEST_DATABASE_URL;
const network={cluster:"devnet",rpcUrl:"http://127.0.0.1:8899",programId:PREDICT_PROGRAM_ID,collateralMint:DEVNET_MUSDC_MINT};
const key=()=>Keypair.generate().publicKey.toBase58();
async function fixture(){
 const db=openDatabase(url!),catalog=new CatalogService(new PrismaCatalogStore(db),network,"database"),address=key();let now=200000;
 const group:ObservedGroup={groupAddress:address,programId:PREDICT_PROGRAM_ID,authority:key(),groupId:"1",name:"Synthetic intelligence fixture only",startUnix:now-60,endUnix:now+3600,resolved:false,winningLeg:255,slot:"1",observedAtUnix:now,legs:[0,1,2].map(i=>({address:key(),groupAddress:address,collateralMint:DEVNET_MUSDC_MINT,endUnix:now+3600,resolved:false,label:`Outcome ${i}`}))};
 const quote:GroupQuote={liquidityVerified:true,budgetMicro:"10000000",quotedAtUnix:now,eligible:false,reason:null,protectedSurplusMicro:"2",optimisticSurplusMicro:"5",yesPrices:[0.4,0.4,0.4],yesPriceSum:1.2,drift:0.2,solFeeLamports:"0",solFeeNote:"not measured",simulated:false};
 async function refresh(){group.observedAtUnix=now;group.slot=String(now);quote.quotedAtUnix=now;await catalog.applyRead([group],now,false);await catalog.attachQuotes([{groupAddress:address,quote}]);}
 await refresh();const history=new MarketIntelligence(db,catalog,network,()=>now,{answerSeconds:0,heldDayMarkets:0,spacingSeconds:{"24h":15,"7d":15,"30d":15}}),analytics=new IntelligenceAnalytics(db,catalog,network,history,()=>now);
 async function approve(){await catalog.decide({groupAddress:address,status:"approved",actor:"fixture",nowUnix:now,rulesNote:"Test fixture only",riskNote:"Test fixture only",reviewEvidence:{authority:group.authority,deadlineUnix:group.endUnix,outcomes:group.legs.map(l=>({legAddress:l.address,definition:l.label})),normalResolution:"Exactly one fixture wins",settlementEvidence:"Isolated fixture",cancellationRules:"Cancel fixture"}});}
 async function cleanup(){await db.marketObservation.deleteMany({where:{groupAddress:address}});await db.approvalEvent.deleteMany({where:{groupAddress:address}});await db.catalogGroup.deleteMany({where:{groupAddress:address}});await db.$disconnect();}
 return{db,catalog,address,group,quote,history,analytics,refresh,approve,cleanup,advance:()=>{now+=15;},now:()=>now};
}
test("real refresh contract archives once per bucket, keeps candidates private and replays after restart",{skip:!url},async()=>{
 const f=await fixture();try{
  const a=await Promise.all([f.history.capture(f.now()),f.history.capture(f.now())]);assert.equal(a.reduce((s,r)=>s+r.captured,0),1);
  await assert.rejects(f.history.history(f.address,"24h"),/reviewed catalog/);
  await f.approve();f.advance();await f.refresh();await f.history.capture(f.now());
  const restarted=new MarketIntelligence(f.db,f.catalog,network,f.now,{answerSeconds:0,heldDayMarkets:0,spacingSeconds:{"24h":15,"7d":15,"30d":15}}),h=await restarted.history(f.address,"24h",2);
  assert.equal(h.summary.samples,2);assert.equal(h.summary.quality.pricedSamples,2);assert.equal(h.summary.quality.meanAbsoluteDriftPpm,200000);assert.equal(h.summary.quality.comparablePairs,1);assert.equal(h.series[0]?.reviewed,false);assert.equal(h.series[0]?.yesQuotes,undefined);assert.equal(h.summary.strategyBudgets.some(b=>b.strategy==="yes"),false);assert.equal(h.series[1]?.reviewed,true);assert.equal(h.summary.changeCount,1);assert.equal(h.summary.executionEnabled,false);
  f.advance();await f.history.capture(f.now());assert.equal((await restarted.history(f.address,"24h")).summary.samples,2); // no stale refresh backfill
  f.group.resolved=true;f.group.winningLeg=0;await f.refresh();await f.history.capture(f.now());assert.ok((await restarted.history(f.address,"24h")).summary.changes.some(c=>c.fields.includes("identity_or_resolution")));
  const row=await f.db.marketObservation.findFirstOrThrow({where:{groupAddress:f.address}});await f.db.marketObservation.update({where:{id:row.id},data:{payload:"{}"}});await assert.rejects(restarted.history(f.address,"24h"),/checksum/);
 }finally{await f.cleanup();}
});
test("history bounds raw analysis and samples only actual observations across requested windows",{skip:!url},async()=>{
 const f=await fixture();try{
  const data=Array.from({length:5001},(_,i)=>{const at=f.now()-i*15,p:MarketHistoryPoint={groupAddress:f.address,outcomeLabels:["A","B","C"],legAddresses:["a","b","c"],observedAtUnix:at,slot:String(at),fingerprint:"test",source:"controlled_demo",approvalStatus:"candidate",reviewed:false,reasons:["unapproved"],yesPrices:i===4?null:[0.3,0.3,0.3],quote:null},payload=JSON.stringify(p);return{id:randomUUID(),groupAddress:f.address,observedAtUnix:at,bucketUnix:Math.floor(at/15)*15,slot:String(at),fingerprint:p.fingerprint,payload,payloadHash:createHash("sha256").update(payload).digest("hex")};});
  await f.db.marketObservation.createMany({data});
  const h=await f.history.history(f.address,"24h",20,true);assert.equal(h.truncated,false);assert.equal(h.summary.samples,5001);assert.equal(h.series.length,20);assert.equal(h.series.at(-1)?.observedAtUnix,f.now());assert.equal(h.coverage,"collected_observations_only");
  // A longer window is read whole at its spacing, so the same readings come back and nothing is cut.
  const long = await f.history.history(f.address,"7d",20,true); assert.equal(long.truncated,false); assert.equal(long.summary.samples,5001); assert.equal(long.series.length,20);
  await assert.rejects(f.history.history(f.address,"24h",721,true));
 }finally{await f.cleanup();}
});
test("operator analytics uses immutable verified receipts, audited usage declarations and excludes funding",{skip:!url},async()=>{
 const f=await fixture(),wallet=key(),operator=key(),basketId=randomUUID();
 const r:WalletReceipt={cluster:"devnet",programId:PREDICT_PROGRAM_ID,collateralMint:DEVNET_MUSDC_MINT,wallet,market:f.group.legs[0]!.address,signature:`swap-${randomUUID()}`,slot:"20",transactionIndex:0,finality:"finalized",outcome:"success",walletFeeLamports:"5000",balances:[{account:"cash",mint:DEVNET_MUSDC_MINT,decimals:6,preMicro:"10",postMicro:"5"},{account:"n",mint:"n",decimals:6,preMicro:"0",postMicro:"8"}],trade:{kind:"buy",mint:"n",quantityMicro:"8",collateralMicro:"5"}};
 try{
  await new PortfolioLedger(f.db,DEVNET_MUSDC_MINT).ingestVerified({ ...r, protocolFeeMicro: "2" });
  const rs=[r,{...r,market:f.group.legs[1]!.address,signature:`swap-${randomUUID()}`},{...r,market:f.group.legs[2]!.address,signature:`swap-${randomUUID()}`}];
  for(const extra of rs.slice(1))await new PortfolioLedger(f.db,DEVNET_MUSDC_MINT).ingestVerified(extra);
  await f.db.trackedBasketPlan.create({data:{id:basketId,wallet,requestId:randomUUID(),groupAddress:f.address,fingerprint:"fixture",budgetMicro:"15",legs:JSON.stringify(rs.map(x=>({market:x.market,mint:x.trade!.mint})))}});
  for(const [leg,receipt]of rs.entries())await f.db.trackedExecutionAttempt.create({data:{id:randomUUID(),basketId,wallet,leg,market:receipt.market,mint:receipt.trade!.mint,signature:receipt.signature,messageHash:"fixture",quoteId:"fixture",inputMicro:"5",minimumMicro:"8",state:"reconciled",createdAt:new Date(f.now() * 1000 + 1000),receiptHash:createHash("sha256").update(JSON.stringify(receipt)).digest("hex")}});
  const first = await f.db.trackedExecutionAttempt.findFirstOrThrow({ where: { basketId, leg: 0 } });
  await f.db.hostedPreparation.createMany({ data: [first.id, randomUUID()].map(id => ({
    id, action: "buy", wallet, groupAddress: f.address, market: first.market, basketId, leg: 0,
    messageHash: first.messageHash, decisionVersion: 1, expiresAt: new Date(f.now() * 1000 + 5000),
    createdAt: new Date(f.now() * 1000),
  })) });
  await f.analytics.classify(operator,{wallet,category:"operator_test",reason:"Synthetic test wallet"});
  const report=await f.analytics.report({window:"7d",group:f.address});assert.equal(report.activity.categories.find(c=>c.category==="operator_test")?.swapTransactions,3);assert.equal(report.activity.categories.find(c=>c.category==="operator_test")?.collateralExchanged.amount,15n);assert.equal(report.activity.completedBaskets.find(c=>c.category==="operator_test")?.count,1);assert.equal(report.activity.claimTransactions,0);assert.equal(report.activity.protocolFees?.amount,2n);
  assert.equal(report.activity.protocolFeeSwapCount,1);assert.equal(report.activity.preparedFirstLeg,2);assert.equal(report.activity.matchedFirstLeg,1);
  assert.equal(report.activity.quoteToExecutionRate,0.5);
  assert.deepEqual(report.activity.conversion, [{
    budgetMicro: "15", category: "operator_test", preparations: 2, firstSwaps: 1, completedBaskets: 1,
    completedSpendMicro: 15n, realizedBaskets: 0, realizedCollateralMicro: null, walletFeeLamports: 15000n, sharedWalletFeeLamports: 0n,
  }]);
  await f.db.hostedPreparation.update({ where: { id: first.id }, data: { expiresAt: first.createdAt } });
  const expired = await f.analytics.report({});
  assert.equal(expired.activity.preparedFirstLeg, 2);
  assert.equal(expired.activity.conversion[0]?.firstSwaps, 0);
  assert.equal(expired.activity.conversion[0]?.completedBaskets, 0);
  await f.db.hostedPreparation.update({ where: { id: first.id }, data: { expiresAt: new Date(f.now()*1000+5000) } });
  for (const [index, buy] of rs.entries()) {
    const collateral = index === 2 ? "6" : "8";
    const disposal: WalletReceipt = {
      ...buy, signature: `disposal-${randomUUID()}`, slot: "25", trade: index === 2
        ? { kind: "sell", mint: "n", quantityMicro: "8", collateralMicro: collateral } : null,
      claim: index === 2 ? undefined : { yesMint: "y", noMint: "n", winningSide: "no", noBurnMicro: "8", yesBurnMicro: "0", collateralMicro: collateral },
      balances: [{ ...buy.balances[0]!, preMicro: "0", postMicro: collateral }, { ...buy.balances[1]!, preMicro: "8", postMicro: "0" }],
    };
    await new PortfolioLedger(f.db, DEVNET_MUSDC_MINT).ingestVerified(disposal);
  }
  const realized = (await f.analytics.report({})).activity.conversion[0];
  assert.equal(realized?.realizedCollateralMicro,7n);
  assert.equal(realized?.realizedBaskets,1);
  assert.equal(realized?.walletFeeLamports,30000n);assert.equal(report.activity.walletsArePeople,false);assert.equal(report.executionEnabled,false);
  await f.analytics.classify(operator,{wallet,category:"guided_demo",reason:"Explicit reclassification"});assert.equal(await f.db.activityClassificationEvent.count({where:{wallet}}),2);
  assert.equal((await f.analytics.report({})).activity.categories.find(c=>c.category==="guided_demo")?.swapTransactions,4);
  await f.db.trackedExecutionAttempt.updateMany({where:{basketId,leg:1},data:{receiptHash:"mismatch"}});assert.equal((await f.analytics.report({})).activity.completedBaskets.find(c=>c.category==="guided_demo")?.count,0);
  await assert.rejects(f.analytics.classify(operator,{wallet,category:"organic_people",reason:"false"}));
  await assert.rejects(f.analytics.report({window:"__proto__"}));
  await f.db.walletReceipt.updateMany({where:{wallet},data:{payloadHash:"corrupt"}});await assert.rejects(f.analytics.report({}),/checksum/);
 }finally{await f.db.hostedPreparation.deleteMany({where:{basketId}});await f.db.trackedExecutionAttempt.deleteMany({where:{basketId}});await f.db.trackedBasketPlan.deleteMany({where:{id:basketId}});await f.db.walletReceipt.deleteMany({where:{wallet}});await f.db.activityClassification.deleteMany({where:{wallet}});await f.db.activityClassificationEvent.deleteMany({where:{wallet}});await f.cleanup();}
});
test("history and analytics HTTP preserve public review boundaries, signed body/path binding and replay protection",{skip:!url},async()=>{
 const f=await fixture(),signer=Keypair.generate(),operator=signer.publicKey.toBase58(),auth=new OperatorAuth(new PrismaChallengeStore(f.db),"https://intelligence.example",v=>v===operator);
 const server=createServer(createCatalogHandler({service:f.catalog,cluster:"devnet",auth,isOperator:v=>v===operator,refresh:async()=>{},intelligence:{history:(g,w,m)=>f.history.history(g,w,m),report:b=>f.analytics.report(b),classify:(op,b)=>f.analytics.classify(op,b)}}));
 server.listen(0,"127.0.0.1");await once(server,"listening");const a=server.address();if(!a||typeof a==='string')throw Error();const origin=`http://127.0.0.1:${a.port}`;
 try{
  await f.history.capture(f.now());assert.equal((await fetch(origin+`/catalog/${f.address}/history`)).status,404);
  await f.approve();assert.equal((await fetch(origin+`/catalog/${f.address}/history?window=7d&points=2`)).status,200);
  assert.equal((await fetch(origin+`/catalog/${f.address}/history?window=__proto__`)).status,400);assert.equal((await fetch(origin+`/catalog/${f.address}/history?window=7d&window=24h`)).status,400);assert.equal((await fetch(origin+`/catalog/${f.address}/history?points=721`)).status,400);
  assert.notEqual((await fetch(origin+"/operations/analytics")).status,200);assert.equal((await fetch(origin+"/operations/analytics",{method:"POST",headers:{"x-operator-pubkey":operator},body:"{}"})).status,403);
  const body=JSON.stringify({group:f.address}),c=await auth.issue({operator,method:"POST",path:"/operations/analytics",bodyHash:bodyDigest(Buffer.from(body))}),pk=createPrivateKey({key:Buffer.concat([Buffer.from("302e020100300506032b657004220420","hex"),Buffer.from(signer.secretKey.subarray(0,32))]),format:"der",type:"pkcs8"});
  const options={method:"POST",body,headers:{"x-operator-pubkey":operator,"x-operator-challenge":c.id,"x-operator-signature":sign(null,Buffer.from(challengeMessage(c)),pk).toString("base64")}};
  assert.equal((await fetch(origin+"/operations/activity-classification",options)).status,403);
  assert.equal((await fetch(origin+"/operations/analytics",{...options,body:"{}"})).status,403);
  assert.equal((await fetch(origin+"/operations/analytics",options)).status,200);assert.equal((await fetch(origin+"/operations/analytics",options)).status,403);
 }finally{server.close();await once(server,"close");await f.db.operatorChallenge.deleteMany({where:{operator}});await f.cleanup();}
});

test("collector archives paired estimates and reports pre-review samples separately", { skip: !url }, async () => {
  const f = await fixture();
  try {
    await f.history.capture(f.now());
    const fixed = (value: number) => new BN(BigInt(Math.floor(value * 2 ** 48)).toString());
    const captureBoth = async () => {
      const lZero = 10_000_000;
      const depth = lZero * Math.sqrt(f.group.endUnix - f.now());
      const market = { startTs: new BN(f.group.startUnix), endTs: new BN(f.group.endUnix), lastAccrualTs: new BN(f.now()),
        lZero: fixed(lZero), totalLpShares: fixed(1), reserveYes: fixed(depth * .1978), reserveNo: fixed(depth * .6978), resolved: false };
      await f.history.capture(f.now(), [{ group: f.group, markets: [market, market, market] as unknown as import("@pm-amm/sdk").MarketAccount[] }]);
    };
    // Every preset is sized once a minute, so the paired samples are taken in the first 15 seconds of a minute.
    const toNextMinute = () => { do f.advance(); while ((Math.floor(f.now() / 15) * 15) % 60 !== 0); };
    toNextMinute();
    await f.refresh();
    await captureBoth();
    await f.approve();
    toNextMinute();
    await f.refresh();
    await captureBoth();
    const report = await f.analytics.report({ window: "24h", group: f.address });
    const sample = report.groupHistory!.series;
    assert.equal(sample[0]?.yesQuotes, undefined);
    assert.deepEqual(sample[1]?.yesQuotes?.map(q => q.budgetMicro), ["5000000", "10000000", "25000000"]);
    assert.equal(sample[2]?.reviewed, true);
    assert.equal(report.opportunityCoverage.rows.find(r => r.cohort === "candidate" && r.strategy === "yes" && r.budgetMicro === "5000000")?.quotedSamples, 1);
    assert.equal(report.opportunityCoverage.rows.find(r => r.cohort === "reviewed" && r.strategy === "yes" && r.budgetMicro === "5000000")?.quotedSamples, 1);
  } finally { await f.cleanup(); }
});

test("public stats count only receipt-verified baskets and drop declared test wallets",{skip:!url},async()=>{
 const f=await fixture(),wallet=key(),basketId=randomUUID();
 const r:WalletReceipt={cluster:"devnet",programId:PREDICT_PROGRAM_ID,collateralMint:DEVNET_MUSDC_MINT,wallet,market:f.group.legs[0]!.address,signature:`public-${randomUUID()}`,slot:"20",transactionIndex:0,finality:"finalized",outcome:"success",walletFeeLamports:"5000",balances:[{account:"cash",mint:DEVNET_MUSDC_MINT,decimals:6,preMicro:"10",postMicro:"5"},{account:"n",mint:"n",decimals:6,preMicro:"0",postMicro:"8"}],trade:{kind:"buy",mint:"n",quantityMicro:"8",collateralMicro:"5"}};
 const rs=[r,{...r,market:f.group.legs[1]!.address,signature:`public-${randomUUID()}`},{...r,market:f.group.legs[2]!.address,signature:`public-${randomUUID()}`}];
 try{
  const before=await new PublicMetrics(f.db,f.catalog,network,f.history,f.now,everyReading).stats();
  await new PortfolioLedger(f.db,DEVNET_MUSDC_MINT).ingestVerified({...r,protocolFeeMicro:"2"});
  for(const extra of rs.slice(1))await new PortfolioLedger(f.db,DEVNET_MUSDC_MINT).ingestVerified(extra);
  await f.db.trackedBasketPlan.create({data:{id:basketId,wallet,requestId:randomUUID(),groupAddress:f.address,fingerprint:"fixture",budgetMicro:"15",legs:JSON.stringify(rs.map(x=>({market:x.market,mint:x.trade!.mint})))}});
  for(const [leg,receipt]of rs.entries())await f.db.trackedExecutionAttempt.create({data:{id:randomUUID(),basketId,wallet,leg,market:receipt.market,mint:receipt.trade!.mint,signature:receipt.signature,messageHash:"fixture",quoteId:"fixture",inputMicro:"5",minimumMicro:"8",state:"reconciled",receiptHash:createHash("sha256").update(JSON.stringify(receipt)).digest("hex")}});
  const cached=new PublicMetrics(f.db,f.catalog,network,f.history,f.now,everyReading);
  const after=await cached.stats();
  assert.equal(after.completedBaskets-before.completedBaskets,1);
  assert.equal(after.swapTransactions-before.swapTransactions,3);
  assert.equal(BigInt(after.tradedMicro)-BigInt(before.tradedMicro),15n);
  assert.equal(after.walletAddresses-before.walletAddresses,1);
  assert.equal(after.basis,"finalized_receipts");
  assert.deepEqual(after.latestBaskets[0],{groupAddress:f.address,name:f.group.name,strategy:"no",signatures:rs.map(x=>x.signature)});
  // A journal state alone never counts: a mismatched receipt hash removes the basket.
  await f.db.trackedExecutionAttempt.updateMany({where:{basketId,leg:2},data:{receiptHash:"0".repeat(64)}});
  assert.equal((await new PublicMetrics(f.db,f.catalog,network,f.history,f.now,everyReading).stats()).completedBaskets,before.completedBaskets);
  assert.equal((await cached.stats()).completedBaskets,after.completedBaskets,"results are shared for a minute");
  await f.analytics.classify(key(),{wallet,category:"operator_test",reason:"Synthetic test wallet"});
  const excluded=await new PublicMetrics(f.db,f.catalog,network,f.history,f.now,everyReading).stats();
  assert.equal(excluded.swapTransactions,before.swapTransactions);
  assert.equal(excluded.excludedTestWallets-before.excludedTestWallets,1);
 }finally{
  await f.db.trackedExecutionAttempt.deleteMany({where:{basketId}});await f.db.trackedBasketPlan.deleteMany({where:{id:basketId}});
  await f.db.activityClassificationEvent.deleteMany({where:{wallet}});await f.db.activityClassification.deleteMany({where:{wallet}});
  await f.db.walletReceipt.deleteMany({where:{wallet}});await f.cleanup();
 }
});
// The fixture's readings are seconds apart, so these reports read every one instead of the hosted sample.
const everyReading={day:15,week:15};
test("parity monitor lists reviewed markets only, with live gap and window figures",{skip:!url},async()=>{
 const f=await fixture();try{
  await f.history.capture(f.now());
  assert.equal((await new PublicMetrics(f.db,f.catalog,network,f.history,f.now,everyReading).parity()).markets.some(m=>m.groupAddress===f.address),false,"candidates stay private");
  await f.approve();f.advance();await f.refresh();await f.history.capture(f.now());
  const report=await new PublicMetrics(f.db,f.catalog,network,f.history,f.now,everyReading).parity();
  const market=report.markets.find(m=>m.groupAddress===f.address)!;
  assert.ok(market);assert.equal(market.open,true);assert.equal(market.current?.driftPpm,200000);
  assert.equal(market.windows["24h"].pricedSamples,2);assert.equal(market.windows["24h"].meanAbsoluteDriftPpm,200000);assert.equal(market.windows["24h"].overroundShare,1);
  assert.equal(market.spark.length,96);assert.equal(market.spark.at(-1)?.driftPpm,200000);
  assert.equal(report.budgetMicro,"10000000");
  // Without a fresh observation there is no live figure, only history.
  for(let i=0;i<5;i++)f.advance();
  const later=(await new PublicMetrics(f.db,f.catalog,network,f.history,f.now,everyReading).parity()).markets.find(m=>m.groupAddress===f.address)!;
  assert.equal(later.current,null);assert.equal(later.windows["24h"].pricedSamples,2);
 }finally{await f.cleanup();}
});
