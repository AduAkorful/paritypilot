import test from "node:test";
import assert from "node:assert/strict";
import { createPublicKey, verify } from "node:crypto";
import { Keypair } from "@solana/web3.js";
import { alertSettingsChallengeMessage, requestAlertSettings } from "../../src/wallet/alert-settings-auth.js";
import { signGuestAlertPreferences, signGuestNotifications } from "../../src/wallet/read-auth.js";
test("settings messages are locally signed with a distinct purpose and checked challenge",async()=>{
 const key=Keypair.generate(),now=Date.now(),c={id:"a".repeat(43),wallet:key.publicKey.toBase58(),audience:"http://localhost:4191",bodyHash:"b".repeat(64),cluster:"devnet" as const,expiresAt:new Date(now+60000).toISOString()};
 const expected={wallet:c.wallet,audience:c.audience,bodyHash:c.bodyHash},message=alertSettingsChallengeMessage(c,expected,now),signature=await signGuestAlertPreferences(key.secretKey,message);
 const pk=createPublicKey({key:Buffer.concat([Buffer.from("302a300506032b6570032100","hex"),key.publicKey.toBuffer()]),format:"der",type:"spki"});
 assert.equal(verify(null,Buffer.from(message),pk,signature),true);await assert.rejects(signGuestNotifications(key.secretKey,message));await assert.rejects(signGuestAlertPreferences(key.secretKey,"Sign a transaction"));
 assert.throws(()=>alertSettingsChallengeMessage({...c,bodyHash:"c".repeat(64)},expected,now));assert.throws(()=>alertSettingsChallengeMessage(c,expected,now+60000));
});
test("cancelling a settings signature never submits a preferences update",async()=>{
 const original=globalThis.fetch,controller=new AbortController();let calls=0;
 globalThis.fetch=async(url,init)=>{calls++;assert.equal(String(url),"http://localhost:4191/wallet/alert-settings/challenge");const body=JSON.parse(String(init?.body));return new Response(JSON.stringify({challenge:{...body,id:"a".repeat(43),audience:"http://localhost:4191",cluster:"devnet",expiresAt:new Date(Date.now()+60000).toISOString()}}));};
 try{await assert.rejects(requestAlertSettings({backend:"http://localhost:4191",wallet:"fixture",body:{action:"update",cutoffAlerts:false,qualityAlerts:true},signal:controller.signal,sign:async()=>{controller.abort();return new Uint8Array(64);}}));assert.equal(calls,1);}finally{globalThis.fetch=original;}
});
