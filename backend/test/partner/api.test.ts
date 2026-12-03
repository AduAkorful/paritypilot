import { reviewQuoteFixture } from "../catalog/quote-fixture.js";
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { Keypair } from "@solana/web3.js";
import type { ObservedGroup } from "@paritypilot/domain";
import { CatalogService } from "../../src/catalog/service.js";
import { MemoryCatalogStore } from "../../src/catalog/store.js";
import { partnerLoopback } from "../../src/partner/api.js";
import { createCatalogHandler } from "../../src/server.js";
const key=()=>Keypair.generate().publicKey.toBase58();
async function fixture(cluster="devnet", historyGate?:Promise<void>, onHistory?:()=>void) {
 const now=Math.floor(Date.now()/1000), catalog=new CatalogService(new MemoryCatalogStore(),{programId:"program",collateralMint:"mint"},"memory");
 const groups:ObservedGroup[]=Array.from({length:3},(_,i)=>{const groupAddress=key();return {programId:"program",groupAddress,authority:key(),groupId:String(i),name:`Fixture ${i}`,startUnix:now-60,endUnix:now+3600,resolved:false,winningLeg:255,slot:"50",observedAtUnix:now,legs:[0,1,2].map(n=>({address:key(),groupAddress,collateralMint:"mint",endUnix:now+3600,resolved:false,label:`Outcome ${n}`}))};});
 await catalog.applyRead(groups,now,false,groups.map(reviewQuoteFixture));
 for(const g of groups.slice(0,2))await catalog.decide({groupAddress:g.groupAddress,status:"approved",actor:"operator",nowUnix:now,rulesNote:"fixture",riskNote:"Fixture only",reviewEvidence:{authority:g.authority,deadlineUnix:g.endUnix,outcomes:g.legs.map(l=>({legAddress:l.address,definition:l.label})),normalResolution:"one outcome",settlementEvidence:"fixture",cancellationRules:"fixture",rulesSource:"https://example.com/fixture"}});
 await catalog.decide({groupAddress:groups[1]!.groupAddress,status:"suspended",actor:"operator",nowUnix:now,rulesNote:"fixture",riskNote:""});
 let calls=0;
 const server=createServer(createCatalogHandler({service:catalog,cluster,auth:null,isOperator:()=>false,refresh:async()=>{},intelligence:{history:async(group,window,maximum)=>{calls++;onHistory?.();await historyGate;return {groupAddress:group,window,maximum,coverage:"collected_observations_only",truncated:false,series:[]};},report:async()=>({}),classify:async()=>({})}}));
 server.listen(0,"127.0.0.1");await once(server,"listening");const address=server.address();if(!address||typeof address==="string")throw Error();
 return {origin:`http://127.0.0.1:${address.port}`,groups,server,calls:()=>calls};
}
async function close(server:ReturnType<typeof createServer>){server.close();await once(server,"close");}
test("v1 pages reviewed markets by stable address and keeps candidate history private",async()=>{
 const f=await fixture();try{
  const first=await fetch(f.origin+"/api/v1/markets?limit=1"), a=await first.json();assert.equal(first.status,200);assert.equal(first.headers.get("cache-control"),"no-store");assert.equal(a.apiVersion,"v1");assert.equal(a.executionEnabled,false);assert.equal(a.coverage,"reviewed_catalog_only");assert.equal(a.markets.length,1);assert.equal(a.markets[0].snapshotFresh,true);assert.equal(a.markets[0].executable,false);assert.ok(a.nextCursor);
  const second=await (await fetch(f.origin+`/api/v1/markets?limit=1&cursor=${a.nextCursor}`)).json();assert.equal(second.markets.length,1);assert.equal(second.nextCursor,null);
  assert.deepEqual([a.markets[0].groupAddress,second.markets[0].groupAddress],f.groups.slice(0,2).map(g=>g.groupAddress).sort());assert.ok(!JSON.stringify([a,second]).includes(f.groups[2]!.groupAddress));
  assert.equal((await fetch(f.origin+`/api/v1/markets/${f.groups[2]!.groupAddress}/history`)).status,404);assert.equal(f.calls(),0);
  const h=await (await fetch(f.origin+`/api/v1/markets/${f.groups[0]!.groupAddress}/history?window=7d&points=2`)).json();assert.equal(h.history.coverage,"collected_observations_only");assert.equal(h.history.maximum,2);assert.equal(f.calls(),1);
  for(const query of ["limit=51","limit=0","limit=1&limit=2","limit=1e1","cursor=invalid","x=1"])assert.equal((await fetch(f.origin+`/api/v1/markets?${query}`)).status,400);
  for(const query of ["points=101","points=1","window=__proto__","points=2&points=3"])assert.equal((await fetch(f.origin+`/api/v1/markets/${f.groups[0]!.groupAddress}/history?${query}`)).status,400);
  assert.equal((await fetch(f.origin+"/api/v1/markets",{method:"POST"})).status,405);
 }finally{await close(f.server);}
});
test("v1 fails closed off devnet and limits repeated requests",async()=>{
 const off=await fixture("mainnet");try{assert.equal((await fetch(off.origin+"/api/v1/markets")).status,503);}finally{await close(off.server);}
 const f=await fixture();try{for(let i=0;i<60;i++)assert.equal((await fetch(f.origin+"/api/v1/markets?limit=1")).status,200);const limited=await fetch(f.origin+"/api/v1/markets");assert.equal(limited.status,429);assert.equal(limited.headers.get("retry-after"),"60");}finally{await close(f.server);}
});

test("v1 preview admits only direct loopback connections",()=>{
 for(const ip of ["127.0.0.1","::1","::ffff:127.0.0.1"])assert.equal(partnerLoopback(ip),true);
 for(const ip of [undefined,"10.0.0.1","192.168.1.2","::ffff:192.168.1.2","127.0.0.2"])assert.equal(partnerLoopback(ip),false);
});

test("v1 bounds concurrent expensive history requests",async()=>{
 let release!:()=>void, ready!:()=>void, count=0;const gate=new Promise<void>(resolve=>{release=resolve;}), allStarted=new Promise<void>(resolve=>{ready=resolve;});
 const f=await fixture("devnet",gate,()=>{if(++count===4)ready();});
 try { const url=f.origin+`/api/v1/markets/${f.groups[0]!.groupAddress}/history`;const pending=Array.from({length:4},()=>fetch(url));await allStarted;assert.equal((await fetch(url)).status,503);release();assert.deepEqual((await Promise.all(pending)).map(r=>r.status),[200,200,200,200]); } finally { release();await close(f.server); }
});
