import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { PublicKey, Keypair, SystemProgram, type VersionedTransaction } from "@solana/web3.js";
import { AccountLayout, MintLayout, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import type { MarketAccount } from "@pm-amm/sdk";
import { DEVNET_GENESIS_HASH, DEVNET_MUSDC_MINT, PREDICT_PROGRAM_ID } from "../src/network.js";
import { openReadClient } from "../src/groups.js";
import { readSimulatedExit } from "../src/exit-quote.js";
import { quoteSwap } from "../src/pm-amm-helpers.js";
const { BN } = createRequire(import.meta.url)("@anchor-lang/core") as typeof import("@anchor-lang/core");
const network={cluster:"devnet",rpcUrl:"http://127.0.0.1:8899",programId:PREDICT_PROGRAM_ID,collateralMint:DEVNET_MUSDC_MINT};
function fixture(){
 const {client}=openReadClient(network),wallet=Keypair.generate().publicKey,market=Keypair.generate().publicKey,group=Keypair.generate().publicKey,authority=Keypair.generate().publicKey;
 const yes=client.yesMint(market),no=client.noMint(market),collateral=new PublicKey(DEVNET_MUSDC_MINT),now=Math.floor(Date.now()/1000);
 const fixed=(n:number)=>new BN(BigInt(Math.floor(n*2**48)).toString());
 const lZero=1000000, reserve=lZero*Math.sqrt(3600)/Math.sqrt(2*Math.PI);
 const account={group,authority,endTs:new BN(now+3600),lastAccrualTs:new BN(now),collateralMint:collateral,yesMint:yes,noMint:no,resolved:false,winningSide:0,lZero:fixed(lZero),totalLpShares:fixed(1),reserveYes:fixed(reserve),reserveNo:fixed(reserve)} as MarketAccount;
 const groupAccount={authority,endTs:account.endTs,legCount:3,legs:[market,Keypair.generate().publicKey,Keypair.generate().publicKey],resolved:false};
 client.program.coder.accounts.decode=((name:string)=>name==="market"?account:groupAccount) as typeof client.program.coder.accounts.decode;
 const info=(owner:PublicKey,data:Buffer,lamports=1)=>({owner,data,lamports,executable:false,rentEpoch:0});
 const token=(mint:PublicKey,quantity:bigint)=>{const data=Buffer.alloc(AccountLayout.span);mint.toBuffer().copy(data);wallet.toBuffer().copy(data,32);data.writeBigUInt64LE(quantity,64);data[108]=1;return info(TOKEN_PROGRAM_ID,data);};
 const mintData=Buffer.alloc(MintLayout.span);mintData[44]=6;mintData[45]=1;
 const mints=[collateral,yes,no],atas=mints.map(m=>getAssociatedTokenAddressSync(m,wallet));
 const rows=mints.map((mint,i)=>({pubkey:atas[i]!,account:token(mint,[10000000n,1000000n,500000n][i]!)}));
 const values=new Map<string,ReturnType<typeof info>>([[wallet.toBase58(),info(SystemProgram.programId,Buffer.alloc(0),1000000)],[market.toBase58(),info(client.programId,Buffer.from([1]))],[group.toBase58(),info(client.programId,Buffer.from([2]))],...mints.map(m=>[m.toBase58(),info(TOKEN_PROGRAM_ID,mintData)] as const),...rows.map(row=>[row.pubkey.toBase58(),row.account] as const)]);
 client.connection.getGenesisHash=async()=>DEVNET_GENESIS_HASH;
 client.connection.getAccountInfo=async(key)=>values.get(key.toBase58())??null;
 client.connection.getMultipleAccountsInfoAndContext=async(keys)=>({context:{slot:50},value:keys.map(k=>values.get(k.toBase58())??null)});
 client.connection.getTokenAccountsByOwner=async()=>({context:{slot:50},value:rows});
 client.connection.getLatestBlockhash=async()=>({blockhash:Keypair.generate().publicKey.toBase58(),lastValidBlockHeight:100});
 client.connection.getFeeForMessage=async()=>({context:{slot:50},value:5000});
 let calls=0,simulationSlot=50,wrongOwner=false;
 client.connection.simulateTransaction=(async(tx:VersionedTransaction,config:unknown)=>{
  calls++;assert.ok(tx.signatures.every(s=>s.every(b=>b===0)));assert.equal(tx.message.compiledInstructions.length,2);
  assert.deepEqual(config,{sigVerify:false,replaceRecentBlockhash:false,commitment:"confirmed",minContextSlot:50,accounts:{encoding:"base64",addresses:atas.map(String)}});
  const output=BigInt(quoteSwap(account,"yesToUsdc",1000000).out);
  return {context:{slot:simulationSlot},value:{err:null,logs:[],unitsConsumed:100000,accounts:mints.map((mint,i)=>{const t=token(mint,[10000000n+output,0n,500000n][i]!);return {owner:wrongOwner?SystemProgram.programId.toBase58():t.owner.toBase58(),data:[t.data.toString("base64"),"base64"],lamports:1,executable:false,rentEpoch:0};})}};
 }) as unknown as typeof client.connection.simulateTransaction;
 client.connection.sendTransaction=async()=>{throw Error("A read must never send");};
 return {client,wallet,market,yes,no,rows,token,account,groupAccount,calls:()=>calls,advance:()=>{simulationSlot=51;},wrongOwner:()=>{wrongOwner=true;}};
}
test("exit uses installed SDK swap builder and simulates an unsigned, full-balance message with fee-aware output",async()=>{
 const f=fixture(),r=await readSimulatedExit(f.client,network,f.wallet,f.market,f.yes);
 assert.equal(r.quantityMicro,"1000000");assert.equal(r.afterInputMicro,"0");assert.ok(BigInt(r.minimumOutputMicro)>0n);assert.equal(r.networkFeeLamports,"5000");assert.equal(f.calls(),1);
});
test("exit refuses non-ATA quantities, resolved markets, bad membership and unavailable fees before simulation",async()=>{
 const f=fixture();f.rows.push({pubkey:Keypair.generate().publicKey,account:f.token(f.yes,1n)});
 await assert.rejects(readSimulatedExit(f.client,network,f.wallet,f.market,f.yes),/Non-associated/);assert.equal(f.calls(),0);
 const g=fixture();g.account.resolved=true;await assert.rejects(readSimulatedExit(g.client,network,g.wallet,g.market,g.yes),/no longer/);
 const h=fixture();h.groupAccount.legs[0]=Keypair.generate().publicKey;await assert.rejects(readSimulatedExit(h.client,network,h.wallet,h.market,h.yes),/identity/);
 const j=fixture();j.client.connection.getFeeForMessage=async()=>({context:{slot:50},value:null});await assert.rejects(readSimulatedExit(j.client,network,j.wallet,j.market,j.yes),/fee/);assert.equal(j.calls(),0);
});
test("exit refuses mixed banks and simulated token owner mismatches instead of reporting false proceeds",async()=>{
 const f=fixture();f.advance();await assert.rejects(readSimulatedExit(f.client,network,f.wallet,f.market,f.yes),/share a bank/);
 const g=fixture();g.wrongOwner();await assert.rejects(readSimulatedExit(g.client,network,g.wallet,g.market,g.yes),/Invalid simulated/);
});
