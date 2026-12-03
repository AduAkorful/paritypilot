import test from "node:test";
import assert from "node:assert/strict";
import { createPrivateKey, randomUUID, sign } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { PrismaClient } from "@prisma/client";
import { Keypair } from "@solana/web3.js";
import { walletNotificationMessage, walletReadMessage } from "@paritypilot/domain";
import { WalletNotifications, publishNotification } from "../../src/notifications/service.js";
import { notificationRoutes } from "../../src/notifications/http.js";
import { WalletReadAuth } from "../../src/wallet-auth/auth.js";
import { bodyDigest } from "../../src/operator-auth/auth.js";
import { createCatalogHandler } from "../../src/server.js";
import { CatalogService } from "../../src/catalog/service.js";
import { MemoryCatalogStore } from "../../src/catalog/store.js";
const url=process.env.PARITY_TEST_DATABASE_URL;
test("notification facts deduplicate concurrently, paginate ties, and mark read only for their owner",{skip:!url},async()=>{
 const db=new PrismaClient({datasources:{db:{url:url!}}}),wallet=randomUUID(),other=randomUUID();
 const event={wallet,eventKey:"same-event",kind:"execution_unknown" as const,severity:"critical" as const,title:"Unknown",message:"Reconcile",href:"/baskets#fixture"};
 try{
  await Promise.all([publishNotification(db,event),publishNotification(db,event)]);
  assert.equal(await db.walletNotification.count({where:{wallet}}),1);
  const first=(await db.walletNotification.findFirstOrThrow({where:{wallet}})).id;
  const at=new Date(); await db.walletNotification.createMany({data:Array.from({length:28},(_,i)=>({...event,id:randomUUID(),eventKey:`e${i}`,createdAt:at}))});
  await publishNotification(db,{...event,wallet:other});
  const service=new WalletNotifications(db),a=await service.list(wallet); assert.equal(a.notifications.length,25);assert.equal(a.unread,29);assert.ok(a.nextCursor);
  const b=await service.list(wallet,a.nextCursor!);assert.equal(b.notifications.length,4);assert.equal(b.nextCursor,null);
  assert.equal(new Set([...a.notifications,...b.notifications].map(n=>n.id)).size,29);
  const foreign=(await db.walletNotification.findFirstOrThrow({where:{wallet:other}})).id;
  assert.equal((await service.acknowledge(wallet,[first,foreign])).updated,1);
  assert.equal((await service.acknowledge(wallet,[first])).updated,0);
  assert.equal((await service.list(other)).unread,1);
  await assert.rejects(service.list(wallet,"bad")); await assert.rejects(service.acknowledge(wallet,[]));
  await assert.rejects(publishNotification(db,{...event,href:"https://evil.example"}));
 }finally{await db.walletNotification.deleteMany({where:{wallet:{in:[wallet,other]}}});await db.$disconnect();}
});
test("notification HTTP proofs bind owner, purpose, body and nonce; public reads and event injection are refused",{skip:!url},async()=>{
 const db=new PrismaClient({datasources:{db:{url:url!}}}),key=Keypair.generate(),wallet=key.publicKey.toBase58();
 let now=new Date(); const audience="https://notifications.example";
 const auth=new WalletReadAuth(db,audience,()=>now,"notifications"),portfolio=new WalletReadAuth(db,audience,()=>now);
 const service=new WalletNotifications(db),catalog=new CatalogService(new MemoryCatalogStore(),{programId:"program",collateralMint:"mint"},"memory");
 const server=createServer(createCatalogHandler({service:catalog,cluster:"devnet",auth:null,isOperator:()=>false,refresh:async()=>{},walletRoute:notificationRoutes(auth,service)}));
 server.listen(0,"127.0.0.1");await once(server,"listening");const addr=server.address();if(!addr||typeof addr==='string')throw Error();const origin=`http://127.0.0.1:${addr.port}`;
 const pk=createPrivateKey({key:Buffer.concat([Buffer.from("302e020100300506032b657004220420","hex"),Buffer.from(key.secretKey.subarray(0,32))]),format:"der",type:"pkcs8"});
 async function proof(body:object,purpose="notifications") {const bytes=Buffer.from(JSON.stringify(body)),c=await(purpose==="notifications"?auth:portfolio).issue(wallet,bodyDigest(bytes));return {bytes,headers:{"x-wallet-public-key":wallet,"x-wallet-challenge":c.id,"x-wallet-signature":sign(null,Buffer.from(purpose==="notifications"?walletNotificationMessage(c):walletReadMessage(c)),pk).toString("base64")}};}
 const post=(p:Awaited<ReturnType<typeof proof>>)=>fetch(origin+"/wallet/notifications",{method:"POST",headers:p.headers,body:p.bytes});
 try{
  assert.equal((await fetch(origin+"/wallet/notifications")).status,405);
  assert.equal((await fetch(origin+"/wallet/notifications",{method:"POST",headers:{"x-wallet-public-key":wallet},body:'{"action":"list"}'})).status,403);
  assert.equal((await post(await proof({action:"list"},"portfolio"))).status,403);
  const p=await proof({action:"list",wallet:"spoof"});
  assert.equal((await post({...p,bytes:Buffer.from('{"action":"mark_read","ids":[]}')})).status,403);
  const responses=await Promise.all([post(p),post(p)]);assert.deepEqual(responses.map(r=>r.status).sort(),[200,403]);assert.equal((await responses.find(r=>r.status===200)!.json()).wallet,wallet);
  assert.equal((await post(await proof({action:"publish",title:"forged"}))).status,400);
  const expired=await proof({action:"list"});now=new Date(now.getTime()+120000);assert.equal((await post(expired)).status,403);
 }finally{server.close();await once(server,"close");await db.walletNotificationChallenge.deleteMany({where:{wallet}});await db.walletReadChallenge.deleteMany({where:{wallet}});await db.$disconnect();}
});
