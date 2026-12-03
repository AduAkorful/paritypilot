import test from "node:test";
import assert from "node:assert/strict";
import { createPublicKey, verify } from "node:crypto";
import { Keypair } from "@solana/web3.js";
import { notificationChallengeMessage, requestNotifications } from "../../src/wallet/notification-auth.js";
import { signGuestNotifications, signGuestRead } from "../../src/wallet/read-auth.js";
import { currentWalletResult, exitEstimateFresh, requestPortfolioAction } from "../../src/wallet/portfolio-auth.js";
test("notification signing is distinct from portfolio signing and validates challenge identity",async()=>{
 const key=Keypair.generate(),now=Date.now(),c={id:"a".repeat(43),wallet:key.publicKey.toBase58(),audience:"http://localhost:4191",bodyHash:"b".repeat(64),cluster:"devnet" as const,expiresAt:new Date(now+60000).toISOString()};
 const expected={wallet:c.wallet,audience:c.audience,bodyHash:c.bodyHash},message=notificationChallengeMessage(c,expected,now),signed=await signGuestNotifications(key.secretKey,message);
 const pk=createPublicKey({key:Buffer.concat([Buffer.from("302a300506032b6570032100","hex"),key.publicKey.toBuffer()]),format:"der",type:"spki"});
 assert.equal(verify(null,Buffer.from(message),pk,signed),true);
 await assert.rejects(signGuestRead(key.secretKey,message));await assert.rejects(signGuestNotifications(key.secretKey,"Sign a transaction"));
 assert.throws(()=>notificationChallengeMessage({...c,bodyHash:"c".repeat(64)},expected,now));assert.throws(()=>notificationChallengeMessage(c,expected,now+60000));
});
test("new purpose transports bind exact action bytes and cancellation never sends the final request",async()=>{
 const original=globalThis.fetch;let calls=0;
 globalThis.fetch=async(url,init)=>{calls++;const body=JSON.parse(String(init?.body));assert.deepEqual(Object.keys(body).sort(),["bodyHash","wallet"]);assert.ok(String(url).endsWith("/challenge"));return new Response(JSON.stringify({challenge:{...body,id:"a".repeat(43),audience:"http://localhost:4191",cluster:"devnet",expiresAt:new Date(Date.now()+60000).toISOString()}}));};
 try{for(const request of [requestNotifications,requestPortfolioAction]){const controller=new AbortController();await assert.rejects(request({backend:"http://localhost:4191",wallet:"fixture",body:{action:"list"},signal:controller.signal,sign:async()=>{controller.abort();return new Uint8Array(64);}}));}assert.equal(calls,2);}finally{globalThis.fetch=original;}
});
test("market directory responses cannot survive reconnect and exit freshness is bounded to five seconds",()=>{
 const session={publicKey:"a"};assert.equal(currentWalletResult(session,session,"a"),true);assert.equal(currentWalletResult(session,{publicKey:"a"},"a"),false);assert.equal(currentWalletResult(session,null,"a"),false);assert.equal(currentWalletResult(session,session,"b"),false);
 assert.equal(exitEstimateFresh(100,105,104),true);for(const [observed,until,now]of [[100,105,106],[100,105,99],[100,106,101],[NaN,105,101]])assert.equal(exitEstimateFresh(observed,until,now),false);
});
