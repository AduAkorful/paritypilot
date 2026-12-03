import test from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import { DEVNET_MUSDC_MINT,PREDICT_PROGRAM_ID,openReadClient,readLpPositions } from "@paritypilot/protocol";
import type { ObservedGroup } from "@paritypilot/domain";
import { CatalogService } from "../../src/catalog/service.js";
import { MemoryCatalogStore } from "../../src/catalog/store.js";
import { WalletLpDirectory } from "../../src/portfolio/lp-discovery.js";
const network={cluster:"devnet",rpcUrl:"http://127.0.0.1:8899",programId:PREDICT_PROGRAM_ID,collateralMint:DEVNET_MUSDC_MINT};
const key=()=>Keypair.generate().publicKey.toBase58();
test("LP discovery paginates scanned markets even when absent, preserves unavailable, and scopes output to the signer",async()=>{
 const catalog=new CatalogService(new MemoryCatalogStore(),network,"memory"), wallet=key(), now=100000;
 const groups:ObservedGroup[]=Array.from({length:15},(_,i)=>{const groupAddress=key();return {programId:PREDICT_PROGRAM_ID,groupAddress,authority:key(),groupId:String(i),name:`Fixture ${i}`,startUnix:now-10,endUnix:now+3600,resolved:false,winningLeg:255,slot:"1",observedAtUnix:now,legs:[0,1,2].map(n=>({address:key(),groupAddress,collateralMint:DEVNET_MUSDC_MINT,endUnix:now+3600,resolved:false,label:`Leg ${n}`}))};});
 await catalog.applyRead(groups,now,false);
 const ordered=groups.flatMap(g=>g.legs.map(l=>l.address)).sort(), present=ordered[42], unavailable=ordered[1];
 const read=(async(_client,_network,owner,markets)=>({wallet:owner.toBase58(),slot:"500",observedAtUnix:now,rows:markets.map(m=>({wallet:owner.toBase58(),market:m.toBase58(),positionAddress:key(),slot:"500",observedAtUnix:now,status:m.toBase58()===present?"present":m.toBase58()===unavailable?"unavailable":"absent",position:m.toBase58()===present?{shares:"1",sharePercentage:{units:1000000,decimals:4,roundedDown:false},collateralDepositedMicro:"1",excessYesMicro:"0",excessNoMicro:"0"}:null,executionEnabled:false}))})) as typeof readLpPositions;
 const service=new WalletLpDirectory(catalog,network,{open:openReadClient,read});
 const first=await service.discover(wallet);assert.equal(first.scanned,40);assert.equal(first.positions.length,0);assert.equal(first.unavailableCount,1);assert.equal(first.absent,39);assert.ok(first.nextCursor);assert.equal(first.nextCursor,ordered[39]);
 const second=await service.discover(wallet,first.nextCursor!);assert.equal(second.scanned,5);assert.equal(second.positions.length,1);assert.equal(second.positions[0]!.market,present);assert.equal(second.nextCursor,null);assert.equal(second.wallet,wallet);assert.equal(second.executionEnabled,false);
});
test("LP discovery refuses mismatched scan results and never turns them into an empty portfolio",async()=>{
 const catalog=new CatalogService(new MemoryCatalogStore(),network,"memory"), groupAddress=key(),now=100000;
 const group:ObservedGroup={programId:PREDICT_PROGRAM_ID,groupAddress,authority:key(),groupId:"1",name:"fixture",startUnix:0,endUnix:200000,resolved:false,winningLeg:255,slot:"1",observedAtUnix:now,legs:[0,1,2].map(i=>({address:key(),groupAddress,collateralMint:DEVNET_MUSDC_MINT,endUnix:200000,resolved:false,label:String(i)}))};await catalog.applyRead([group],now,false);
 const read=(async()=>({wallet:key(),slot:"1",observedAtUnix:now,rows:[]})) as unknown as typeof readLpPositions;
 await assert.rejects(new WalletLpDirectory(catalog,network,{open:openReadClient,read}).discover(key()),/identity/);
});
