import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createPrivateKey, sign } from "node:crypto";
import { once } from "node:events";
import { readdirSync } from "node:fs";
import { createServer } from "node:http";
import { PrismaClient } from "@prisma/client";
import { Keypair } from "@solana/web3.js";
import { DEVNET_GENESIS_HASH, DEVNET_MUSDC_MINT, PREDICT_PROGRAM_ID, openReadClient } from "@paritypilot/protocol";
import { CatalogService } from "../../src/catalog/service.js";
import { MemoryCatalogStore } from "../../src/catalog/store.js";
import { OperatorReadiness } from "../../src/operations/service.js";
import { bodyDigest, challengeMessage, OperatorAuth, PrismaChallengeStore } from "../../src/operator-auth/auth.js";
import { createCatalogHandler } from "../../src/server.js";
const url=process.env.PARITY_TEST_DATABASE_URL;
// The newest migration in the repository, so adding one does not break this suite.
const latestMigration=readdirSync(new URL("../../prisma/migrations",import.meta.url),{withFileTypes:true}).filter(entry=>entry.isDirectory()).map(entry=>entry.name).sort().at(-1);
const network={cluster:"devnet",rpcUrl:"http://127.0.0.1:8899",programId:PREDICT_PROGRAM_ID,collateralMint:DEVNET_MUSDC_MINT};
const catalog=()=>new CatalogService(new MemoryCatalogStore(),network,"memory");
test("readiness reports honest disabled send gates and refuses stale catalog or wrong genesis",{skip:!url},async()=>{
 const db=new PrismaClient({datasources:{db:{url:url!}}}),service=catalog(),now=Math.floor(Date.now()/1000);
 const open:typeof openReadClient=(config)=>{const c=openReadClient(config);c.connection.getGenesisHash=async()=>DEVNET_GENESIS_HASH;return c;};
 try{
  service.noteAttempt(now,false,null);
  const ops=new OperatorReadiness(db,service,network,{operator:true,wallet:true},open);
  const ready=await ops.inspect();assert.equal(ready.readOnlyReady,true);assert.equal(ready.tradingReady,false);assert.equal(ready.claimsReady,false);assert.equal(ready.storage.migration,latestMigration);
  service.noteAttempt(now-31,false,null);assert.equal((await ops.inspect()).readOnlyReady,false);
  service.noteAttempt(now,false,null);
  const wrong:typeof openReadClient=(config)=>{const c=openReadClient(config);c.connection.getGenesisHash=async()=>"mainnet";return c;};
  assert.equal((await new OperatorReadiness(db,service,network,{operator:true,wallet:true},wrong).inspect()).rpc.devnetVerified,false);
  assert.equal((await new OperatorReadiness(db,service,network,{operator:false,wallet:true},open).inspect()).readOnlyReady,false);
 }finally{await db.$disconnect();}
});
test("maintenance deletes expired nonces while preserving unexpired proofs and durable notifications",{skip:!url},async()=>{
 const db=new PrismaClient({datasources:{db:{url:url!}}}),wallet=randomUUID();
 const expired={id:randomUUID(),wallet,bodyHash:"h",audience:"https://example.com",expiresAt:new Date("1969-12-31")};
 const live={...expired,id:randomUUID(),expiresAt:new Date("2100-01-01")};
 try{
  for(const table of [db.walletReadChallenge,db.walletBasketChallenge,db.walletSettlementChallenge,db.walletNotificationChallenge,db.walletAlertPreferenceChallenge])await table.createMany({data:[expired,live]});
  const event={id:randomUUID(),wallet,eventKey:"keep",kind:"fixture",severity:"info",title:"Keep",message:"Keep",href:"/baskets"};await db.walletNotification.create({data:event});
  const ops=new OperatorReadiness(db,catalog(),network,{operator:true,wallet:true},openReadClient,()=>new Date(0));
  const result=await ops.pruneExpired();assert.equal(result.removed.portfolio,1);assert.equal(result.removed.baskets,1);assert.equal(result.removed.settlement,1);assert.equal(result.removed.notifications,1);assert.equal(result.removed.alertSettings,1);
  assert.equal(await db.walletReadChallenge.count({where:{wallet}}),1);assert.equal(await db.walletNotification.count({where:{wallet}}),1);
  assert.equal((await ops.pruneExpired()).removed.notifications,0);
 }finally{await Promise.all([db.walletReadChallenge.deleteMany({where:{wallet}}),db.walletBasketChallenge.deleteMany({where:{wallet}}),db.walletSettlementChallenge.deleteMany({where:{wallet}}),db.walletNotificationChallenge.deleteMany({where:{wallet}}),db.walletAlertPreferenceChallenge.deleteMany({where:{wallet}})]);await db.walletNotification.deleteMany({where:{wallet}});await db.$disconnect();}
});
test("operator maintenance routes reject spoofing, wrong action and replay",{skip:!url},async()=>{
 const db=new PrismaClient({datasources:{db:{url:url!}}}),key=Keypair.generate(),operator=key.publicKey.toBase58(),body=Buffer.from("{}");
 const auth=new OperatorAuth(new PrismaChallengeStore(db),"https://ops.example",v=>v===operator);let inspections=0,prunes=0;
 const server=createServer(createCatalogHandler({service:catalog(),cluster:"devnet",auth,isOperator:v=>v===operator,refresh:async()=>{},operations:{inspect:async()=>({checks:++inspections}),pruneExpired:async()=>({checks:++prunes})}}));
 server.listen(0,"127.0.0.1");await once(server,"listening");const address=server.address();if(!address||typeof address==='string')throw Error();const origin=`http://127.0.0.1:${address.port}`;
 try{
  assert.notEqual((await fetch(origin+"/operations/readiness")).status,200);
  assert.equal((await fetch(origin+"/operations/prune-expired-challenges",{method:"POST",headers:{"x-operator-pubkey":operator},body})).status,403);
  const c=await auth.issue({operator,method:"POST",path:"/operations/readiness",bodyHash:bodyDigest(body)});
  const pk=createPrivateKey({key:Buffer.concat([Buffer.from("302e020100300506032b657004220420","hex"),Buffer.from(key.secretKey.subarray(0,32))]),format:"der",type:"pkcs8"});
  const options={method:"POST",body,headers:{"x-operator-pubkey":operator,"x-operator-challenge":c.id,"x-operator-signature":sign(null,Buffer.from(challengeMessage(c)),pk).toString("base64")}};
  assert.equal((await fetch(origin+"/operations/prune-expired-challenges",options)).status,403);assert.equal(prunes,0);
  assert.equal((await fetch(origin+"/operations/readiness",options)).status,200);assert.equal(inspections,1);
  assert.equal((await fetch(origin+"/operations/readiness",options)).status,403);
 }finally{server.close();await once(server,"close");await db.operatorChallenge.deleteMany({where:{operator}});await db.$disconnect();}
});
