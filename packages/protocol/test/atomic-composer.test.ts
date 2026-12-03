import test from "node:test";
import assert from "node:assert/strict";
import { Keypair, VersionedMessage } from "@solana/web3.js";
import { openReadClient } from "../src/groups.js";
import { composeAtomicNoTransaction } from "../src/manual-buy-preview.js";
import { DEVNET_GENESIS_HASH, DEVNET_MUSDC_MINT, PREDICT_PROGRAM_ID } from "../src/network.js";

const network={cluster:"devnet",rpcUrl:"http://localhost:8899",programId:PREDICT_PROGRAM_ID,collateralMint:DEVNET_MUSDC_MINT,genesisHash:DEVNET_GENESIS_HASH};
test("atomic composer emits three wallet-signed NO swaps and canonical optional ATA setup",async()=>{
 const {client}=openReadClient(network),wallet=Keypair.generate().publicKey,markets=[Keypair.generate().publicKey,Keypair.generate().publicKey,Keypair.generate().publicKey] as [typeof wallet,typeof wallet,typeof wallet],authorities=[Keypair.generate().publicKey,Keypair.generate().publicKey,Keypair.generate().publicKey] as [typeof wallet,typeof wallet,typeof wallet];
 const result=await composeAtomicNoTransaction({client,wallet,markets,authorities,legs:[0,1,2].map(()=>({input:1_000_000n,minimumOutput:900_000n})) as [{input:bigint;minimumOutput:bigint},{input:bigint;minimumOutput:bigint},{input:bigint;minimumOutput:bigint}],blockhash:Keypair.generate().publicKey.toBase58()});
 const message=VersionedMessage.deserialize(result.unsigned.message.serialize());
 assert.equal(result.swapCount,3);assert.equal(result.createdMints.length,0);assert.equal(message.header.numRequiredSignatures,1);assert.ok(result.packetBytes<1232);
 assert.equal(message.compiledInstructions.length,4);
});
test("atomic composer rejects zero-output or zero-input legs",async()=>{
 const {client}=openReadClient(network),wallet=Keypair.generate().publicKey,markets=[Keypair.generate().publicKey,Keypair.generate().publicKey,Keypair.generate().publicKey] as [typeof wallet,typeof wallet,typeof wallet],authorities=[Keypair.generate().publicKey,Keypair.generate().publicKey,Keypair.generate().publicKey] as [typeof wallet,typeof wallet,typeof wallet];
 await assert.rejects(composeAtomicNoTransaction({client,wallet,markets,authorities,legs:[{input:1n,minimumOutput:1n},{input:0n,minimumOutput:1n},{input:1n,minimumOutput:1n}],blockhash:Keypair.generate().publicKey.toBase58()}),/invalid/i);
});

test("reviewed groups with a shared authority fit legacy atomic entry even with six missing outcome accounts", async () => {
  const { client } = openReadClient(network);
  const wallet = Keypair.generate().publicKey;
  const authority = Keypair.generate().publicKey;
  const markets = [Keypair.generate().publicKey, Keypair.generate().publicKey, Keypair.generate().publicKey] as [typeof wallet, typeof wallet, typeof wallet];
  const missingMints = markets.flatMap(market => [client.yesMint(market), client.noMint(market)]);
  const leg = { input: 1_000_000n, minimumOutput: 900_000n };
  const common = { client, wallet, markets, authorities: [authority, authority, authority] as [typeof authority, typeof authority, typeof authority],
    legs: [leg, leg, leg] as [typeof leg, typeof leg, typeof leg], blockhash: Keypair.generate().publicKey.toBase58() };
  for (const strategy of ["yes", "no"] as const) {
    const entry = await composeAtomicNoTransaction({ ...common, strategy, missingMints });
    assert.equal(entry.createdMints.length, 6);
    assert.ok(entry.packetBytes <= 1232);
    const exit = await composeAtomicNoTransaction({ ...common, strategy, selling: true });
    assert.equal(exit.createdMints.length, 0);
    assert.ok(exit.packetBytes <= 1232);
  }
});
