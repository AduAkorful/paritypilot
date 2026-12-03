import test from "node:test";
import assert from "node:assert/strict";
import type { PmAmmClient } from "@pm-amm/sdk";
import { Keypair, PublicKey } from "@solana/web3.js";
import { readLpPosition } from "../src/lp-position.js";
import { DEVNET_GENESIS_HASH, DEVNET_MUSDC_MINT, PREDICT_PROGRAM_ID } from "../src/network.js";
const network = { cluster: "devnet", rpcUrl: "http://localhost:8899", programId: PREDICT_PROGRAM_ID, collateralMint: DEVNET_MUSDC_MINT };
function fixture() {
 const wallet=Keypair.generate().publicKey, market=Keypair.generate().publicKey, address=Keypair.generate().publicKey, program=new PublicKey(PREDICT_PROGRAM_ID);
 const marketData={collateralMint:new PublicKey(DEVNET_MUSDC_MINT),totalLpShares: {toString:()=>"100000000000000000000"}};
 const position={owner:wallet,market,shares:{toString:()=>"90000000000000000000"},collateralDeposited:{toString:()=>"1000000"},excessYes:{toString:()=>"5"},excessNo:{toString:()=>"8"}};
 const entries: Array<{owner:PublicKey;data:Buffer}|null>=[{owner:program,data:Buffer.from([0])},{owner:program,data:Buffer.from([1])}];
 const client={programId:program,collateralMint:new PublicKey(DEVNET_MUSDC_MINT),lpPosition:(m:PublicKey,w:PublicKey)=>{assert.ok(m.equals(market)&&w.equals(wallet));return address;},connection:{getGenesisHash:async()=>DEVNET_GENESIS_HASH,getMultipleAccountsInfoAndContext:async(keys:PublicKey[],opts:unknown)=>{assert.ok(keys[0]!.equals(market)&&keys[1]!.equals(address));assert.deepEqual(opts,{commitment:"finalized"});return{context:{slot:42},value:entries};}},program:{coder:{accounts:{decode:(name:string)=>name==="market"?marketData:position}}}} as unknown as PmAmmClient;
 return {wallet,market,address,marketData,position,entries,client};
}
test("LP read returns exact account fields from one finalized bank or an explicitly absent position",async()=>{
 const f=fixture(), r=await readLpPosition(f.client,network,f.wallet,f.market);
 assert.equal(r.slot,"42");assert.equal(r.status,"present");assert.equal(r.position?.shares,"90000000000000000000");assert.equal(r.totalShares,"100000000000000000000");assert.equal(r.position?.collateralDepositedMicro,"1000000");assert.deepEqual(r.position?.sharePercentage,{units:900000,decimals:4,roundedDown:false});assert.equal(r.executionEnabled,false);
 f.entries[1]=null;const absent=await readLpPosition(f.client,network,f.wallet,f.market);assert.equal(absent.status,"absent");assert.equal(absent.position,null);
});
test("LP inspection fails closed on identity, network, account ownership and inconsistent shares",async()=>{
 let f=fixture();f.position.owner=Keypair.generate().publicKey;await assert.rejects(readLpPosition(f.client,network,f.wallet,f.market),/identity/);
 f=fixture();f.position.market=Keypair.generate().publicKey;await assert.rejects(readLpPosition(f.client,network,f.wallet,f.market),/identity/);
 f=fixture();f.marketData.collateralMint=Keypair.generate().publicKey;await assert.rejects(readLpPosition(f.client,network,f.wallet,f.market),/collateral/);
 f=fixture();f.entries[1]!.owner=Keypair.generate().publicKey;await assert.rejects(readLpPosition(f.client,network,f.wallet,f.market),/owner/);
 f=fixture();f.position.shares={toString:()=>"100000000000000000001"};await assert.rejects(readLpPosition(f.client,network,f.wallet,f.market),/exceed/);
 f=fixture();f.client.connection.getGenesisHash=async()=>"mainnet";await assert.rejects(readLpPosition(f.client,network,f.wallet,f.market),/genesis/);
});
test("batch LP read keeps missing, present and malformed accounts distinct at a single finalized slot",async()=>{
 const {readLpPositions}=await import("../src/lp-position.js"), f=fixture(), second=Keypair.generate().publicKey, third=Keypair.generate().publicKey;
 const addresses=[f.address,Keypair.generate().publicKey,Keypair.generate().publicKey];
 f.client.lpPosition=(m)=>m.equals(f.market)?addresses[0]!:m.equals(second)?addresses[1]!:addresses[2]!;
 f.client.connection.getMultipleAccountsInfoAndContext=async(keys,opts)=>{
  assert.equal(keys.length,6);assert.deepEqual(opts,{commitment:"finalized"});
  return {context:{slot:101},value:[f.entries[0]!,f.entries[1]!,f.entries[0]!,null,f.entries[0]!,{...f.entries[1]!,owner:Keypair.generate().publicKey}]} as Awaited<ReturnType<typeof f.client.connection.getMultipleAccountsInfoAndContext>>;
 };
 const r=await readLpPositions(f.client,network,f.wallet,[f.market,second,third]);
 assert.deepEqual(r.rows.map(x=>x.status),["present","absent","unavailable"]);assert.equal(r.slot,"101");assert.ok(r.rows.every(x=>x.slot===r.slot));
 await assert.rejects(readLpPositions(f.client,network,f.wallet,[f.market,f.market]),/distinct/);
});
