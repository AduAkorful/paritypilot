import { openDatabase } from "../../src/db.js";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { Keypair, PublicKey } from "@solana/web3.js";
import { DEVNET_MUSDC_MINT, PREDICT_PROGRAM_ID, openReadClient } from "@paritypilot/protocol";
import type { ObservedGroup, WalletReceipt } from "@paritypilot/domain";
import { CatalogService } from "../../src/catalog/service.js";
import { MemoryCatalogStore } from "../../src/catalog/store.js";
import { WalletMarketDirectory } from "../../src/portfolio/discovery.js";
import { WalletExitEstimates } from "../../src/portfolio/exits.js";
import { PortfolioLedger } from "../../src/portfolio/service.js";
const url=process.env.PARITY_TEST_DATABASE_URL;
const network={cluster:"devnet",rpcUrl:"http://127.0.0.1:8899",programId:PREDICT_PROGRAM_ID,collateralMint:DEVNET_MUSDC_MINT};
const key=()=>Keypair.generate().publicKey.toBase58();
test("market directory joins only signer-owned records with current catalog holdings and reports outage limits",{skip:!url},async()=>{
 const db=openDatabase(url!),wallet=key(),other=key(),groupAddress=key(),now=Math.floor(Date.now()/1000);
 const catalog=new CatalogService(new MemoryCatalogStore(),network,"memory");
 const group:ObservedGroup={programId:PREDICT_PROGRAM_ID,groupAddress,authority:key(),groupId:"1",name:"Discovery fixture",startUnix:now-10,endUnix:now+3600,resolved:false,winningLeg:255,slot:"1",observedAtUnix:now,legs:[0,1,2].map(i=>({address:key(),groupAddress,collateralMint:DEVNET_MUSDC_MINT,endUnix:now+3600,resolved:false,label:`Leg ${i}`}))};
 await catalog.applyRead([group],now,false);
 const {client}=openReadClient(network),held=group.legs[0]!.address,tracked=group.legs[1]!.address,foreign=key();
 const unknown=key();let outage=false;
 const reads={open:openReadClient,inventory:async()=>{if(outage)throw Error("outage");return{slot:"50",positiveMints:[client.yesMint(new PublicKey(held)).toBase58(),DEVNET_MUSDC_MINT,unknown],truncated:false};}};
 const service=new WalletMarketDirectory(db,catalog,network,reads);
 const stored=Array.from({length:57},key);
 try{
  for(const [owner,market] of [...stored.map(m=>[wallet,m]),[other,foreign]] as string[][])await db.walletReceipt.create({data:{wallet:owner!,market:market!,signature:"fixture",slot:"1",transactionIndex:0,payload:"{}",payloadHash:"unused"}});
  await db.trackedBasketPlan.create({data:{id:randomUUID(),wallet,requestId:randomUUID(),groupAddress,fingerprint:"fixture",budgetMicro:"1",legs:JSON.stringify([{market:tracked,mint:key()}])}});
  const a=await service.discover(wallet);assert.equal(a.markets.length,50);assert.ok(a.nextCursor);assert.equal(a.unmatchedMintCount,1);assert.equal(a.executionEnabled,false);
  const b=await service.discover(wallet,a.nextCursor!);const all=[...a.markets,...b.markets];
  assert.equal(all.length,59);assert.equal(new Set(all.map(m=>m.market)).size,59);assert.ok(!all.some(m=>m.market===foreign));
  assert.ok(all.find(m=>m.market===held)?.sources.includes("catalog_holding"));assert.equal(all.find(m=>m.market===held)?.group,groupAddress);assert.ok(all.find(m=>m.market===tracked)?.sources.includes("tracked_basket"));
  const ordering=all.map(m=>m.market);assert.deepEqual(ordering,[...ordering].sort());
  outage=true;const unavailable=await service.discover(wallet);assert.equal(unavailable.inventoryUnavailable,true);assert.equal(unavailable.unmatchedMintCount,null);assert.ok(unavailable.markets.length>0);
  const theirs=await service.discover(other);assert.deepEqual(theirs.markets.map(m=>m.market),[foreign]);
 }finally{await db.walletReceipt.deleteMany({where:{wallet:{in:[wallet,other]}}});await db.trackedBasketPlan.deleteMany({where:{wallet}});await db.$disconnect();}
});
test("exit service preserves unknown cost, checks whole-balance deltas and reservation without financial writes",{skip:!url},async()=>{
 const db=openDatabase(url!),wallet=key(),market=key(),mint=key();
 const simulation={route:"sale" as const,saleOutputMicro:"12",mint,quantityMicro:"20",quotedOutputMicro:"12",minimumOutputMicro:"10",beforeCollateralMicro:"85",afterCollateralMicro:"96",afterInputMicro:"0",beforeOtherMicro:"3",afterOtherMicro:"3",sourceSlot:"50",simulationSlot:"50",quotedAtUnix:Math.floor(Date.now()/1000),networkFeeLamports:"5000",unitsConsumed:123};let calls=0;
 const service=new WalletExitEstimates(db,network,{open:openReadClient,quote:async()=>{calls++;return simulation;}});
 try{
  const unknown=await service.read(wallet,market,mint);assert.equal(unknown.status,"simulated");if(unknown.status!=="simulated")throw Error("Expected simulation");assert.equal(unknown.remainingCost,null);assert.equal(unknown.executionEnabled,false);
  const receipt:WalletReceipt={cluster:"devnet",programId:PREDICT_PROGRAM_ID,collateralMint:DEVNET_MUSDC_MINT,wallet,market,signature:"fixture",slot:"40",transactionIndex:0,finality:"finalized",outcome:"success",walletFeeLamports:"5",balances:[{account:"c",mint:DEVNET_MUSDC_MINT,decimals:6,preMicro:"100",postMicro:"85"},{account:"n",mint,decimals:6,preMicro:"0",postMicro:"20"}],trade:{kind:"buy",mint,quantityMicro:"20",collateralMicro:"15"}};
  await new PortfolioLedger(db,DEVNET_MUSDC_MINT).ingestVerified(receipt);
  const known=await service.read(wallet,market,mint);if(known.status!=="simulated")throw Error("Expected simulation");assert.equal(known.remainingCost?.amount,15n);assert.equal(known.estimatedUnrealizedResult?.amount,-4n);
  simulation.afterInputMicro="1";assert.equal((await service.read(wallet,market,mint)).status,"unavailable");simulation.afterInputMicro="0";
  await db.manualExecutionReservation.create({data:{wallet,market,basketId:randomUUID(),attemptId:randomUUID()}});const before=calls;
  assert.equal((await service.read(wallet,market,mint)).status,"unavailable");assert.equal(calls,before);assert.equal(await db.walletReceipt.count({where:{wallet}}),1);
 }finally{await db.manualExecutionReservation.deleteMany({where:{wallet}});await db.walletReceipt.deleteMany({where:{wallet}});await db.$disconnect();}
});
