import test from "node:test";
import assert from "node:assert/strict";
import { createPublicKey, verify } from "node:crypto";
import { Keypair } from "@solana/web3.js";
import { walletReadMessage, type WalletReadChallenge } from "@paritypilot/domain/wallet-read";
import { readChallengeMessage, signGuestRead } from "../../src/wallet/read-auth.js";

test("guest signs ownership locally and rejects tampered wallet challenges", async () => {
 const key=Keypair.generate(); const now=Date.now();
 const c:WalletReadChallenge={id:"a".repeat(43),wallet:key.publicKey.toBase58(),audience:"https://portfolio.example",bodyHash:"b".repeat(64),cluster:"devnet",expiresAt:new Date(now+120000).toISOString()};
 const expected={wallet:c.wallet,audience:c.audience,bodyHash:c.bodyHash};
 const message=readChallengeMessage(c,expected,now);
 const signature=await signGuestRead(key.secretKey,message);
 const publicKey=createPublicKey({key:Buffer.concat([Buffer.from("302a300506032b6570032100","hex"),key.publicKey.toBuffer()]),format:"der",type:"spki"});
 assert.equal(verify(null,Buffer.from(walletReadMessage(c)),publicKey,signature),true);
 assert.throws(()=>readChallengeMessage({...c,wallet:Keypair.generate().publicKey.toBase58()},expected,now));
 assert.throws(()=>readChallengeMessage({...c,audience:"https://other.example"},expected,now));
 assert.throws(()=>readChallengeMessage(c,expected,now+120000));
 await assert.rejects(signGuestRead(key.secretKey,"Sign this transaction"));
});

test("wallet switching, reconnecting and changing market suppress an old response", async () => {
 const { currentWalletRead } = await import("../../src/wallet/read-auth.js");
 const original={publicKey:"wallet-a"};
 assert.equal(currentWalletRead(original,original,"wallet-a","market-a","market-a"),true);
 assert.equal(currentWalletRead(original,{publicKey:"wallet-b"},"wallet-a","market-a","market-a"),false);
 assert.equal(currentWalletRead(original,{publicKey:"wallet-a"},"wallet-a","market-a","market-a"),false);
 assert.equal(currentWalletRead(original,original,"wallet-a","market-a","market-b"),false);
 assert.equal(currentWalletRead(original,null,"wallet-a","market-a","market-a"),false);
});

test("a cancelled verification never submits a portfolio read or private key", async () => {
 const { requestWalletPortfolio } = await import("../../src/wallet/read-auth.js");
 const controller = new AbortController(); let calls=0;
 const originalFetch=globalThis.fetch;
 globalThis.fetch=async (_url, options) => {
   calls+=1;
   const body=JSON.parse(String(options?.body));
   assert.deepEqual(Object.keys(body).sort(),["bodyHash","wallet"]);
   return new Response(JSON.stringify({challenge:{id:"a".repeat(43),wallet:body.wallet,bodyHash:body.bodyHash,audience:"http://localhost:4191",cluster:"devnet",expiresAt:new Date(Date.now()+60000).toISOString()}}),{status:200});
 };
 try {
  await assert.rejects(requestWalletPortfolio({backend:"http://localhost:4191",wallet:"wallet-a",market:"market-a",mode:"older",signal:controller.signal,sign:async()=>{controller.abort();return new Uint8Array(64)}}));
  assert.equal(calls,1);
 } finally { globalThis.fetch=originalFetch; }
});
