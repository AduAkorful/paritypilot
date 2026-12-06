import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import type { BorshInstructionCoder } from "@anchor-lang/core";
import { Keypair, PublicKey, SystemProgram, type ParsedTransactionWithMeta } from "@solana/web3.js";
import { openReadClient } from "../src/groups.js";
import { DEVNET_MUSDC_MINT, PREDICT_PROGRAM_ID } from "../src/network.js";
import { normalizeAtomicWalletReceipts, normalizeWalletReceipt } from "../src/receipt.js";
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

test("atomic receipt decoder attributes all three output mints and sequential collateral spends", () => {
  const { args, tx, client, wallet, no } = fixture();
  const markets = [Keypair.generate().publicKey, Keypair.generate().publicKey, Keypair.generate().publicKey] as [PublicKey, PublicKey, PublicKey];
  const specs = markets.map((market, i) => ({ market: market.toBase58(), yesMint: client.yesMint(market).toBase58(), noMint: client.noMint(market).toBase58(), input: String(10 + i), minimum: String(18 + i), output: String(20 + i) }));
  const collateral = client.collateralMint;
  const outputMints = specs.map(spec => new PublicKey(spec.noMint));
  const tokenKeys = [Keypair.generate().publicKey, ...outputMints.map(() => Keypair.generate().publicKey)];
  tx.transaction.message.accountKeys = [
    { pubkey: wallet, signer: true, writable: true, source: "transaction" },
    ...tokenKeys.map(pubkey => ({ pubkey, signer: false, writable: true, source: "transaction" as const })),
  ];
  const row = (accountIndex: number, mint: PublicKey, amount: string) => ({ accountIndex, mint: mint.toBase58(), owner: wallet.toBase58(), uiTokenAmount: { amount, decimals: 6, uiAmount: null } });
  tx.meta!.preTokenBalances = [row(1, collateral, "100"), ...outputMints.map((mint, i) => row(i + 2, mint, "0"))];
  tx.meta!.postTokenBalances = [row(1, collateral, "67"), ...outputMints.map((mint, i) => row(i + 2, mint, String(20 + i)))];
  tx.transaction.message.instructions = markets.map((market, i) => ({ programId: client.programId, accounts: [wallet, market, collateral, new PublicKey(specs[i]!.yesMint), outputMints[i]!], data: `swap-${i}` }));
  const receiptArgs = { ...args, markets: specs.map(({ market, yesMint, noMint }) => ({ market, yesMint, noMint })) as [typeof args.market, typeof args.market, typeof args.market], decode: (data: string) => {
    const index = Number(data.slice(-1)); return { name: "swap", data: { direction: { usdcToNo: {} }, amountIn: String(10 + index), minOutput: String(18 + index) } };
  } };
  const receipts = normalizeAtomicWalletReceipts(receiptArgs);
  assert.deepEqual(receipts.map(receipt => receipt.trade?.collateralMicro), ["10", "11", "12"]);
  assert.deepEqual(receipts.map(receipt => receipt.trade?.quantityMicro), ["20", "21", "22"]);
  assert.deepEqual(receipts.map(receipt => receipt.walletFeeLamports), ["5000", "0", "0"]);
  assert.deepEqual(receipts.map(receipt => receipt.balances.find(balance => balance.mint === collateral.toBase58())?.preMicro), ["100", "90", "79"]);
  assert.deepEqual(receipts.map(receipt => receipt.balances.find(balance => balance.mint === collateral.toBase58())?.postMicro), ["90", "79", "67"]);
  tx.meta!.err = { InstructionError: [1, "Custom"] };
  tx.meta!.postTokenBalances = tx.meta!.preTokenBalances!.map(row => ({ ...row, uiTokenAmount: { ...row.uiTokenAmount } }));
  const failed = normalizeAtomicWalletReceipts(receiptArgs);
  assert.ok(failed.every(receipt => receipt.outcome === "failed" && receipt.trade === null));
  assert.deepEqual(failed.map(receipt => receipt.walletFeeLamports), ["5000", "0", "0"]);
});

test("missing finalized transaction remains unknown and is never called failed", async () => {
  const { readWalletReceipt } = await import("../src/receipt.js");
  const { DEVNET_GENESIS_HASH } = await import("../src/network.js");
  const f = fixture();
  f.client.connection.getGenesisHash = async () => DEVNET_GENESIS_HASH;
  f.client.connection.getAccountInfo = async () => ({ owner: f.client.programId, data: Buffer.alloc(1), executable: false, lamports: 1, rentEpoch: 0 });
  f.client.program.coder.accounts.decode = (() => ({ collateralMint: f.client.collateralMint, yesMint: f.yes, noMint: f.no })) as typeof f.client.program.coder.accounts.decode;
  f.client.connection.getParsedTransaction = async () => null;
  const result = await readWalletReceipt({ client: f.client, network: { cluster: "devnet", rpcUrl: "https://api.devnet.solana.com", programId: PREDICT_PROGRAM_ID, collateralMint: DEVNET_MUSDC_MINT }, wallet: f.wallet, market: f.market, signature: "signature" });
  assert.equal(result, null);
});

test("a free swap followed by a pair redemption reads as a sale without a fee, with its leftover opposite tokens", () => {
  const { tx, args, wallet, client, market, yes, no } = fixture();
  const coder = client.program.coder.instruction as BorshInstructionCoder;
  const steps = { swap: coder.decode(coder.encode("swap", { direction: { noToYes: {} }, amountIn: new BN(8), minOutput: new BN(12) }))!,
    redeem: coder.decode(coder.encode("redeemPair", { amount: new BN(12) }))! };
  const row = (index: number, mint: PublicKey, amount: string) => ({ accountIndex: index, mint: mint.toBase58(), owner: wallet.toBase58(), uiTokenAmount: { amount, decimals: 6, uiAmount: null } });
  tx.transaction.message.accountKeys.push({ pubkey: Keypair.generate().publicKey, signer: false, writable: true, source: "transaction" as const });
  tx.transaction.message.instructions = ["swap", "redeem"].map(name => ({ programId: client.programId, accounts: [wallet, market, client.collateralMint, yes, no], data: name }));
  // 20 NO leave the wallet: 8 swapped for 13 YES, 12 redeemed with 12 of those YES for 12 of collateral. One YES is left.
  tx.meta!.preTokenBalances = [row(1, client.collateralMint, "100"), row(2, no, "20"), row(3, yes, "0")];
  tx.meta!.postTokenBalances = [row(1, client.collateralMint, "112"), row(2, no, "0"), row(3, yes, "1")];
  const decode = (data: string) => steps[data as "swap" | "redeem"] as { name: string; data: Record<string, unknown> };
  const receipt = normalizeWalletReceipt({ ...args, decode });
  assert.deepEqual(receipt.trade, { kind: "sell", mint: no.toBase58(), quantityMicro: "20", collateralMicro: "12", pairRemainder: { mint: yes.toBase58(), quantityMicro: "1" } });
  assert.equal(receipt.protocolFeeMicro, undefined);
  // Balances that do not add up to the two instructions leave the economics unknown.
  tx.meta!.postTokenBalances = [row(1, client.collateralMint, "111"), row(2, no, "0"), row(3, yes, "1")];
  assert.equal(normalizeWalletReceipt({ ...args, decode }).trade, null);
});
