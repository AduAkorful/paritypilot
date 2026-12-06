import { openDatabase } from "../../src/db.js";
import test from "node:test";
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { Keypair } from "@solana/web3.js";
import { WalletPortfolioService } from "../../src/portfolio/backfill.js";
import { openReadClient, DEVNET_MUSDC_MINT, PREDICT_PROGRAM_ID, type HistoryProgress } from "@paritypilot/protocol";
const url=process.env.PARITY_TEST_DATABASE_URL;
test("backfill resumes persisted cursors after restart and retains an unresolved batch",{skip:!url},async()=>{
 const db=openDatabase(url!);
 const wallet=Keypair.generate().publicKey.toBase58(), market=Keypair.generate().publicKey.toBase58();
 const network={cluster:"devnet",rpcUrl:"https://api.devnet.solana.com",programId:PREDICT_PROGRAM_ID,collateralMint:DEVNET_MUSDC_MINT};
 const observed={mint:"mint",slot:"100",accounts:[],quantity:{amount:0n,decimals:6,symbol:"OUTCOME"}};
 let beforeSeen:string|undefined, unresolved=false;
 const reads={open:openReadClient,page:async(input:{state:HistoryProgress})=>{
  beforeSeen=input.state.before[wallet];
  return {signatures:unresolved?["missing"]:[],observations:[observed],source:wallet,state:{...input.state,before:{[wallet]:"continuation"}},sourcesTruncated:false,knownSourcesExhausted:false};
 },receipt:async()=>null};
 try {
  await new WalletPortfolioService(db,network,reads).readBatch(wallet,market,"older");
  assert.equal(beforeSeen,undefined);
  await new WalletPortfolioService(db,network,reads).readBatch(wallet,market,"older");
  assert.equal(beforeSeen,"continuation");
  const current=await db.walletHistoryProgress.findUniqueOrThrow({where:{wallet_market:{wallet,market}}});
  unresolved=true;
  const result=await new WalletPortfolioService(db,network,reads).readBatch(wallet,market,"older");
  assert.deepEqual(result.unresolved,["missing"]);
  const after=await db.walletHistoryProgress.findUniqueOrThrow({where:{wallet_market:{wallet,market}}});
  assert.equal(after.version,current.version); assert.equal(after.state,current.state);
 } finally {await db.walletHistoryProgress.deleteMany({where:{wallet}});await db.$disconnect()}
});
