import test from "node:test";
import assert from "node:assert/strict";
import type { PmAmmClient } from "@pm-amm/sdk";
import { AccountLayout, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { Keypair, PublicKey } from "@solana/web3.js";
import { readWalletTokenInventory } from "../src/inventory.js";
import { DEVNET_GENESIS_HASH, DEVNET_MUSDC_MINT, PREDICT_PROGRAM_ID } from "../src/network.js";
const network = { cluster: "devnet", rpcUrl: "http://localhost:8899", programId: PREDICT_PROGRAM_ID, collateralMint: DEVNET_MUSDC_MINT };
function fixture() {
 const wallet = Keypair.generate().publicKey, mint = Keypair.generate().publicKey;
 const row = (amount: bigint, state = 1) => { const data = Buffer.alloc(AccountLayout.span); mint.toBuffer().copy(data); wallet.toBuffer().copy(data,32); data.writeBigUInt64LE(amount,64); data[108]=state; return {pubkey:Keypair.generate().publicKey,account:{owner:TOKEN_PROGRAM_ID,data}}; };
 const rows = [row(0n),row(9n,2),row(4n)];
 const client = {programId:new PublicKey(PREDICT_PROGRAM_ID),collateralMint:new PublicKey(DEVNET_MUSDC_MINT),connection:{getGenesisHash:async()=>DEVNET_GENESIS_HASH,getTokenAccountsByOwner:async(_w:PublicKey,_f:unknown,c:unknown)=>{assert.deepEqual(c,{commitment:"finalized"});return{context:{slot:10},value:rows}}}} as unknown as PmAmmClient;
 return {wallet,mint,rows,row,client};
}
test("inventory discovers positive owned mints once, including frozen balances, without inventing amounts",async()=>{
 const f=fixture(); const r=await readWalletTokenInventory(f.client,network,f.wallet);
 assert.deepEqual(r,{slot:"10",positiveMints:[f.mint.toBase58()],truncated:false});
 f.rows.splice(0,f.rows.length,...Array.from({length:4097},()=>f.row(1n)));
 assert.equal((await readWalletTokenInventory(f.client,network,f.wallet)).truncated,true);
});
test("inventory rejects wrong chain, program, token owner, duplicate account and malformed layout",async()=>{
 const f=fixture(); f.rows[1]!.account.owner=Keypair.generate().publicKey;
 await assert.rejects(readWalletTokenInventory(f.client,network,f.wallet),/Invalid owned/);
 const g=fixture(); Keypair.generate().publicKey.toBuffer().copy(g.rows[1]!.account.data,32);
 await assert.rejects(readWalletTokenInventory(g.client,network,g.wallet),/owner/);
 const h=fixture(); h.rows.push(h.rows[0]!); await assert.rejects(readWalletTokenInventory(h.client,network,h.wallet),/Invalid owned/);
 const j=fixture(); j.rows[0]!.account.data=Buffer.alloc(1); await assert.rejects(readWalletTokenInventory(j.client,network,j.wallet),/Invalid owned/);
 const k=fixture(); k.client.connection.getGenesisHash=async()=>"mainnet"; await assert.rejects(readWalletTokenInventory(k.client,network,k.wallet),/genesis/);
 const l=fixture(); await assert.rejects(readWalletTokenInventory(l.client,{...network,programId:Keypair.generate().publicKey.toBase58()},l.wallet));
});
