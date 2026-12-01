import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import type { BorshInstructionCoder } from "@anchor-lang/core";
import { Keypair, PublicKey, SystemProgram, type ParsedTransactionWithMeta } from "@solana/web3.js";
import { openReadClient } from "./groups.js";
import { DEVNET_MUSDC_MINT, PREDICT_PROGRAM_ID } from "./network.js";
import { normalizeWalletReceipt } from "./receipt.js";
const { BN } = createRequire(import.meta.url)("@anchor-lang/core");
function fixture() {
  const { client } = openReadClient({ cluster: "devnet", rpcUrl: "https://api.devnet.solana.com", programId: PREDICT_PROGRAM_ID, collateralMint: DEVNET_MUSDC_MINT });
  const wallet = Keypair.generate().publicKey, market = Keypair.generate().publicKey;
  const yes = client.yesMint(market), no = client.noMint(market);
  const keys = [wallet, Keypair.generate().publicKey, Keypair.generate().publicKey];
  const row = (index: number, mint: PublicKey, amount: string) => ({ accountIndex: index, mint: mint.toBase58(), owner: wallet.toBase58(), uiTokenAmount: { amount, decimals: 6, uiAmount: null } });
  const coder = client.program.coder.instruction as BorshInstructionCoder;
  const data = coder.encode("swap", { direction: { usdcToNo: {} }, amountIn: new BN(10), minOutput: new BN(19) });
  const decoded = coder.decode(data)!;
  const tx: ParsedTransactionWithMeta = {
    slot: 20, blockTime: 1,
    transaction: { signatures: ["signature"], message: { accountKeys: keys.map((pubkey, index) => ({ pubkey, signer: index === 0, writable: true, source: "transaction" as const })), recentBlockhash: wallet.toBase58(), instructions: [{ programId: client.programId, accounts: [wallet, market, client.collateralMint, yes, no], data: "swap-test-data" }] } },
    meta: { err: null, fee: 5000, preBalances: [10, 0, 0], postBalances: [5, 0, 0], preTokenBalances: [row(1, client.collateralMint, "100"), row(2, no, "0")], postTokenBalances: [row(1, client.collateralMint, "90"), row(2, no, "20")] },
  };
  const args = { transaction: tx, signature: "signature", wallet: wallet.toBase58(), transactionIndex: 4, programId: PREDICT_PROGRAM_ID, collateralMint: DEVNET_MUSDC_MINT, market: { market: market.toBase58(), yesMint: yes.toBase58(), noMint: no.toBase58() }, decode: () => decoded as { name: string; data: Record<string, unknown> } };
  return { tx, args, wallet, client, market, yes, no };
}
test("installed SDK decodes single swap economics matching wallet deltas", () => {
  const { args } = fixture();
  const receipt = normalizeWalletReceipt(args);
  assert.equal(receipt.trade?.kind, "buy"); assert.equal(receipt.trade?.collateralMicro, "10"); assert.equal(receipt.trade?.quantityMicro, "20");
  assert.equal(receipt.walletFeeLamports, "5000");
});
test("additional token-moving instructions prevent guessed acquisition costs", () => {
  const { tx, args, wallet } = fixture();
  tx.transaction.message.instructions.push({ programId: SystemProgram.programId, accounts: [wallet], data: "transfer" });
  assert.equal(normalizeWalletReceipt(args).trade, null);
});
test("missing metadata and ownership changes cannot reconcile", () => {
  const { tx, args } = fixture(); tx.meta!.preTokenBalances = undefined;
  assert.throws(() => normalizeWalletReceipt(args), /metadata unavailable/);
  const other = fixture(); other.tx.meta!.postTokenBalances![0]!.owner = Keypair.generate().publicKey.toBase58();
  assert.throws(() => normalizeWalletReceipt(other.args), /ownership changed/);
});
test("failed transaction with token changes is refused", () => {
  const { tx, args } = fixture(); tx.meta!.err = { InstructionError: [0, "InvalidArgument"] };
  assert.throws(() => normalizeWalletReceipt(args), /Failed transaction changed tokens/);
});

test("missing finalized transaction remains unknown and is never called failed", async () => {
  const { readWalletReceipt } = await import("./receipt.js");
  const { DEVNET_GENESIS_HASH } = await import("./network.js");
  const f = fixture();
  f.client.connection.getGenesisHash = async () => DEVNET_GENESIS_HASH;
  f.client.connection.getAccountInfo = async () => ({ owner: f.client.programId, data: Buffer.alloc(1), executable: false, lamports: 1, rentEpoch: 0 });
  f.client.program.coder.accounts.decode = (() => ({ collateralMint: f.client.collateralMint, yesMint: f.yes, noMint: f.no })) as typeof f.client.program.coder.accounts.decode;
  f.client.connection.getParsedTransaction = async () => null;
  const result = await readWalletReceipt({ client: f.client, network: { cluster: "devnet", rpcUrl: "https://api.devnet.solana.com", programId: PREDICT_PROGRAM_ID, collateralMint: DEVNET_MUSDC_MINT }, wallet: f.wallet, market: f.market, signature: "signature" });
  assert.equal(result, null);
});
