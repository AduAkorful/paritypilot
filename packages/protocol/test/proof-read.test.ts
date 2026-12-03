import test from "node:test";
import assert from "node:assert/strict";
import { AccountLayout, MintLayout, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Keypair, SystemProgram, type Connection, type ParsedTransactionWithMeta } from "@solana/web3.js";
import { normalizeProofReceipt, observeProofBalances } from "../src/proof-read.js";
import { DEVNET_GENESIS_HASH, DEVNET_MUSDC_MINT, PREDICT_PROGRAM_ID } from "../src/network.js";
function fixture() {
 const owner = Keypair.generate().publicKey, mint = Keypair.generate().publicKey, ata = getAssociatedTokenAddressSync(mint, owner), other = Keypair.generate().publicKey;
 const info = (program: typeof owner, data: Buffer, lamports = 1) => ({ owner: program, data, lamports, executable: false, rentEpoch: 0 });
 const mintData = Buffer.alloc(MintLayout.span); mintData[44] = 6; mintData[45] = 1;
 const token = (value: bigint) => { const bytes = Buffer.alloc(AccountLayout.span); mint.toBuffer().copy(bytes); owner.toBuffer().copy(bytes, 32); bytes.writeBigUInt64LE(value, 64); bytes[108] = 1; return info(TOKEN_PROGRAM_ID, bytes); };
 const one = token(5n), two = token(7n);
 const network = { cluster: "devnet", rpcUrl: "http://localhost:8899", programId: PREDICT_PROGRAM_ID, collateralMint: mint.toBase58() };
 // Use the canonical collateral for the guard; mint account contents and owner rows remain canonical.
 const collateral = new (mint.constructor as typeof import("@solana/web3.js").PublicKey)(DEVNET_MUSDC_MINT);
 collateral.toBuffer().copy(one.data); collateral.toBuffer().copy(two.data); const canonicalAta = getAssociatedTokenAddressSync(collateral, owner);
 network.collateralMint = collateral.toBase58();
 const rows = [{ pubkey: canonicalAta, account: one }, { pubkey: other, account: two }];
 let slot = 10, batches = 0;
 const connection = {
  getGenesisHash: async () => DEVNET_GENESIS_HASH,
  getMultipleAccountsInfoAndContext: async (keys: Array<typeof owner>) => { batches++; return { context: { slot: 10 }, value: keys.map(key => key.equals(owner) ? info(SystemProgram.programId, Buffer.alloc(0), 1000) : key.equals(collateral) ? info(TOKEN_PROGRAM_ID, mintData) : key.equals(canonicalAta) ? one : null) }; },
  getTokenAccountsByOwner: async () => ({ context: { slot }, value: rows }),
 } as unknown as Connection;
 const watch = { wallets: [owner.toBase58()], mints: [network.collateralMint], tokenAccounts: [], stateAccounts: [] };
 return { owner, mint: collateral, ata: canonicalAta, other, rows, one, two, connection, network, watch, slot: (v: number) => { slot = v; }, batches: () => batches };
}
test("proof observations enumerate all owner accounts and flag non-ATA holdings at the same bank", async () => {
 const f = fixture(); const state = await observeProofBalances(f.connection, f.network, f.watch, "confirmed");
 assert.equal(state.wallets[f.owner.toBase58()]?.tokens[f.network.collateralMint], "12");
 assert.equal(state.wallets[f.owner.toBase58()]?.nonAssociated[f.network.collateralMint], "7");
 assert.equal(state.accounts[f.other.toBase58()]?.amount, "7");
 f.slot(11); await assert.rejects(observeProofBalances(f.connection, f.network, f.watch, "confirmed"), /context slot/);
 assert.equal(f.batches(), 4);
});
test("wrong owners, frozen accounts, conflicting account reads and wrong genesis are refused", async () => {
 const f = fixture(); f.two.data[108] = 2;
 await assert.rejects(observeProofBalances(f.connection, f.network, f.watch, "confirmed"), /Frozen/);
 f.two.data[108] = 1; Keypair.generate().publicKey.toBuffer().copy(f.two.data, 32);
 await assert.rejects(observeProofBalances(f.connection, f.network, f.watch, "confirmed"), /owner differs/);
 const g = fixture(); g.connection.getGenesisHash = async () => "mainnet";
 await assert.rejects(observeProofBalances(g.connection, g.network, g.watch, "confirmed"), /genesis/);
});
test("finalized metadata adds all rows per owner/mint and refuses changed ownership or missing units", () => {
 const wallet = Keypair.generate().publicKey, a = Keypair.generate().publicKey, b = Keypair.generate().publicKey, mint = DEVNET_MUSDC_MINT;
 const row = (accountIndex: number, amount: string) => ({ accountIndex, mint, owner: wallet.toBase58(), programId: TOKEN_PROGRAM_ID.toBase58(), uiTokenAmount: { amount, decimals: 6, uiAmount: null } });
 const tx: ParsedTransactionWithMeta = { slot: 20, transaction: { signatures: ["sig"], message: { accountKeys: [wallet, a, b].map((pubkey, i) => ({ pubkey, signer: i === 0, writable: true })), instructions: [], recentBlockhash: a.toBase58() } }, meta: { err: null, fee: 5, preBalances: [100, 0, 0], postBalances: [95, 0, 0], preTokenBalances: [row(1, "5"), row(2, "7")], postTokenBalances: [row(1, "10"), row(2, "10")] } };
 const watch = { wallets: [wallet.toBase58()], mints: [mint], tokenAccounts: [a.toBase58(), b.toBase58()], stateAccounts: [] };
 const receipt = normalizeProofReceipt(tx, "sig", watch);
 assert.equal(receipt.tokenDeltas[wallet.toBase58()]?.[mint], "8"); assert.equal(receipt.solDeltas[wallet.toBase58()], "-5");
 tx.meta!.postTokenBalances![1]!.owner = a.toBase58(); assert.throws(() => normalizeProofReceipt(tx, "sig", watch), /ownership/);
 tx.meta!.postTokenBalances![1]!.owner = wallet.toBase58(); tx.meta!.postTokenBalances![1]!.uiTokenAmount.decimals = 9;
 assert.throws(() => normalizeProofReceipt(tx, "sig", watch), /units/);
 tx.meta!.preTokenBalances = undefined; assert.throws(() => normalizeProofReceipt(tx, "sig", watch), /Incomplete/);
});
