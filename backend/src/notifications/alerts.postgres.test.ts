import test from "node:test";
import assert from "node:assert/strict";
import { createPrivateKey, randomUUID, sign } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { Keypair } from "@solana/web3.js";
import { PrismaClient } from "@prisma/client";
import { walletAlertPreferenceMessage, walletNotificationMessage, type ObservedGroup } from "@paritypilot/domain";
import { WalletReadAuth } from "../wallet-auth/auth.js";
import { bodyDigest } from "../operator-auth/auth.js";
import { CatalogService } from "../catalog/service.js";
import { MemoryCatalogStore } from "../catalog/store.js";
import { createCatalogHandler } from "../server.js";
import { AlertPreferences, alertPreferenceRoutes } from "./preferences.js";
import { TrackedMarketAlerts } from "./alerts.js";
import { publishNotification } from "./service.js";
const url=process.env.PARITY_TEST_DATABASE_URL;
const key=()=>Keypair.generate().publicKey.toBase58();
test("tracked cutoff and quality alerts honor preferences, deduplicate concurrently and preserve mandatory alerts",{skip:!url},async()=>{
 const db=new PrismaClient({datasources:{db:{url:url!}}}),wallet=key(),other=key(),groupAddress=key(),now=100000;
 const catalog=new CatalogService(new MemoryCatalogStore(),{programId:"program",collateralMint:"mint"},"memory");
 const group:ObservedGroup={groupAddress,programId:"program",authority:key(),groupId:"1",name:"Test only",startUnix:now-100,endUnix:now+2000,resolved:false,winningLeg:255,slot:"10",observedAtUnix:now,legs:[0,1,2].map(i=>({address:key(),groupAddress,collateralMint:"mint",endUnix:now+2000,resolved:false,label:`Leg ${i}`}))};
 const settings=new AlertPreferences(db),runner=new TrackedMarketAlerts(db,catalog);
 try{
  await catalog.applyRead([group],now,false);
  await db.trackedBasketPlan.createMany({data:[wallet,wallet,other].map(w=>({id:randomUUID(),wallet:w,requestId:randomUUID(),groupAddress,fingerprint:"fixture",budgetMicro:"1",legs:"[]"}))});
  await settings.write(other,false,true);
  const runs=await Promise.all([runner.run(now),runner.run(now)]);assert.equal(runs.reduce((n,r)=>n+r.created,0),1);
  assert.equal(await db.walletNotification.count({where:{wallet,kind:"market_cutoff"}}),1);assert.equal(await db.walletNotification.count({where:{wallet:other,kind:"market_cutoff"}}),0);
  await settings.write(wallet,true,false);group.legs[0]!.collateralMint="wrong";await catalog.applyRead([group],now,false);
  assert.equal((await runner.run(now)).created,1);assert.equal(await db.walletNotification.count({where:{wallet:other,kind:"market_quality"}}),1);assert.equal(await db.walletNotification.count({where:{wallet,kind:"market_quality"}}),0);
  await settings.write(other,true,true);
  assert.equal((await runner.run(now)).created,0);assert.equal(await db.walletNotification.count({where:{wallet:other,kind:"market_cutoff"}}),0);
  await publishNotification(db,{wallet,eventKey:"mandatory",kind:"execution_failed",severity:"critical",title:"Failed",message:"Review",href:"/baskets"});
  assert.equal(await db.walletNotification.count({where:{wallet,kind:"execution_failed"}}),1);
  // An old snapshot does not create a fresh warning or cutoff alert.
  group.observedAtUnix=now-100;await catalog.applyRead([group],now,false);assert.equal((await runner.run(now)).created,0);
  catalog.noteAttempt(now,true,"Outage");await assert.rejects(runner.run(now),/healthy/);
 }finally{await db.walletNotification.deleteMany({where:{wallet:{in:[wallet,other]}}});await db.walletAlertPreference.deleteMany({where:{wallet:{in:[wallet,other]}}});await db.trackedBasketPlan.deleteMany({where:{wallet:{in:[wallet,other]}}});await db.$disconnect();}
});
test("settings require their own one-use signed action and are scoped to signer",{skip:!url},async()=>{
 const db=new PrismaClient({datasources:{db:{url:url!}}}),signer=Keypair.generate(),wallet=signer.publicKey.toBase58(),other=key(),audience="https://alerts.example";
 const auth=new WalletReadAuth(db,audience,undefined,"alert-settings"),notificationAuth=new WalletReadAuth(db,audience,undefined,"notifications");
 const service=new AlertPreferences(db),catalog=new CatalogService(new MemoryCatalogStore(),{programId:"program",collateralMint:"mint"},"memory");
 const server=createServer(createCatalogHandler({service:catalog,cluster:"devnet",auth:null,isOperator:()=>false,refresh:async()=>{},walletRoute:alertPreferenceRoutes(auth,service)}));
 server.listen(0,"127.0.0.1");await once(server,"listening");const a=server.address();if(!a||typeof a==='string')throw Error();const origin=`http://127.0.0.1:${a.port}`;
 const pk=createPrivateKey({key:Buffer.concat([Buffer.from("302e020100300506032b657004220420","hex"),Buffer.from(signer.secretKey.subarray(0,32))]),format:"der",type:"pkcs8"});
 async function proof(body:object,purpose:"settings"|"notifications"="settings") {const bytes=Buffer.from(JSON.stringify(body)),c=await(purpose==="settings"?auth:notificationAuth).issue(wallet,bodyDigest(bytes));return {bytes,headers:{"x-wallet-public-key":wallet,"x-wallet-challenge":c.id,"x-wallet-signature":sign(null,Buffer.from(purpose==="settings"?walletAlertPreferenceMessage(c):walletNotificationMessage(c)),pk).toString("base64")}};}
 const post=(p:Awaited<ReturnType<typeof proof>>)=>fetch(origin+"/wallet/alert-settings",{method:"POST",headers:p.headers,body:p.bytes});
 try{
  assert.equal((await fetch(origin+"/wallet/alert-settings")).status,405);assert.equal((await fetch(origin+"/wallet/alert-settings",{method:"POST",body:'{"action":"read"}'})).status,403);
  assert.equal((await post(await proof({action:"read"},"notifications"))).status,403);
  const read=await post(await proof({action:"read"}));assert.deepEqual(await read.json(),{wallet,cutoffAlerts:true,qualityAlerts:true});
  const p=await proof({action:"update",cutoffAlerts:false,qualityAlerts:true});
  assert.equal((await post({...p,bytes:Buffer.from('{"action":"update","cutoffAlerts":true,"qualityAlerts":true}')})).status,403);
  assert.equal((await post(p)).status,200);assert.equal((await post(p)).status,403);
  assert.deepEqual(await service.read(wallet),{wallet,cutoffAlerts:false,qualityAlerts:true});assert.deepEqual(await service.read(other),{wallet:other,cutoffAlerts:true,qualityAlerts:true});
  assert.equal((await post(await proof({action:"update",cutoffAlerts:true,qualityAlerts:true,wallet:other}))).status,400);
 }finally{server.close();await once(server,"close");await db.walletAlertPreference.deleteMany({where:{wallet:{in:[wallet,other]}}});await db.walletAlertPreferenceChallenge.deleteMany({where:{wallet}});await db.walletNotificationChallenge.deleteMany({where:{wallet}});await db.$disconnect();}
});
