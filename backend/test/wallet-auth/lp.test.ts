import test from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import type { WalletReadAuth } from "../../src/wallet-auth/auth.js";
import { walletRoutes } from "../../src/wallet-auth/http.js";

test("LP endpoint requires authorization, uses the signed owner, and validates market addresses", async () => {
 const wallet=Keypair.generate().publicKey.toBase58(), other=Keypair.generate().publicKey.toBase58(), market=Keypair.generate().publicKey.toBase58();
 let authorized: string | null=null, seen="";
 const auth={authorize:async()=>authorized} as unknown as WalletReadAuth;
 const route=walletRoutes(auth,async()=>({}),{discover:async()=>({}),exit:async()=>({}),lp:async(owner,address)=>{seen=owner;return {wallet:owner,market:address};},lpDiscover:async(owner,cursor)=>{seen=owner;return {wallet:owner,cursor:cursor??null};}});
 const invoke=(body:unknown)=>route("/wallet/portfolio",body,Buffer.from(JSON.stringify(body)),{});
 assert.equal((await invoke({action:"lp_position",market,wallet:other})).status,403);
 authorized=wallet;
 assert.equal((await invoke({action:"lp_position",market:"not-a-key"})).status,400);
 const result=await invoke({action:"lp_position",market,wallet:other});
 assert.equal(result.status,200);assert.equal(seen,wallet);assert.deepEqual(result.body,{wallet,market});
 assert.equal((await invoke({action:"lp_discover",cursor:"invalid"})).status,400);
 const listing=await invoke({action:"lp_discover",cursor:market,wallet:other});assert.equal(listing.status,200);assert.equal(seen,wallet);assert.deepEqual(listing.body,{wallet,cursor:market});
 authorized=null;assert.equal((await invoke({action:"lp_discover"})).status,403);
});
