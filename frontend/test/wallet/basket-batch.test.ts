import test from "node:test";
import assert from "node:assert/strict";
import { Keypair, SystemProgram, Transaction } from "@solana/web3.js";
import { nextBatchStep, type BatchView, type SignedBatch } from "../../src/wallet/basket-batch.js";
import { standardWalletProvider } from "../../src/wallet/standard-wallet.js";
import { authorizePreparedLegacyBatch, signBrowserLegacyBatch, signGuestLegacyBatch } from "../../src/wallet/transaction-signing.js";

function transfer(key: Keypair, lamports: number) {
  return new Transaction({ feePayer: key.publicKey, recentBlockhash: Keypair.generate().publicKey.toBase58() })
    .add(SystemProgram.transfer({ fromPubkey: key.publicKey, toPubkey: Keypair.generate().publicKey, lamports }));
}
function requests(key: Keypair, count: number) {
  return Array.from({ length: count }, (_, index) => ({ transaction: transfer(key, index + 1), wallet: key.publicKey.toBase58(), isCurrent: () => true }));
}
const signAll = (key: Keypair) => async (transactions: Transaction[]) => transactions.map(transaction => { transaction.sign(key); return transaction; });

test("one wallet prompt signs every transaction of a batch, each held to its exact message", async () => {
  const key = Keypair.generate(), batch = requests(key, 3);
  let prompts = 0;
  const provider = { publicKey: key.publicKey, signAllTransactions: async (transactions: Transaction[]) => { prompts++; return signAll(key)(transactions); } };
  const signed = await signBrowserLegacyBatch(batch, provider);
  assert.equal(prompts, 1);
  assert.equal(signed.length, 3);
  for (const [index, transaction] of signed.entries()) {
    assert.ok(transaction.verifySignatures());
    assert.deepEqual(transaction.serializeMessage(), batch[index]!.transaction.serializeMessage());
    assert.equal(batch[index]!.transaction.signatures[0]?.signature ?? null, null);
  }
  assert.equal(signGuestLegacyBatch(requests(key, 2), key.secretKey).every(transaction => transaction.verifySignatures()), true);
});

test("a batch is refused when the wallet cannot sign one, drops one, reorders or alters a transaction", async () => {
  const key = Keypair.generate();
  await assert.rejects(signBrowserLegacyBatch(requests(key, 2), { publicKey: key.publicKey }), /cannot sign several/);
  const dropped = { publicKey: key.publicKey, signAllTransactions: async (transactions: Transaction[]) => (await signAll(key)(transactions)).slice(1) };
  await assert.rejects(signBrowserLegacyBatch(requests(key, 2), dropped), /different number/);
  const reordered = { publicKey: key.publicKey, signAllTransactions: async (transactions: Transaction[]) => (await signAll(key)(transactions)).reverse() };
  await assert.rejects(signBrowserLegacyBatch(requests(key, 2), reordered), /modified or invalid/);
  const altered = { publicKey: key.publicKey, signAllTransactions: async (transactions: Transaction[]) => {
    transactions[1]!.recentBlockhash = Keypair.generate().publicKey.toBase58();
    return signAll(key)(transactions);
  } };
  await assert.rejects(signBrowserLegacyBatch(requests(key, 2), altered), /modified or invalid/);
  const other = Keypair.generate();
  await assert.rejects(signBrowserLegacyBatch(requests(key, 2), { publicKey: other.publicKey, signAllTransactions: signAll(other) }), /cannot sign several/);
  const rejected = { publicKey: key.publicKey, signAllTransactions: async () => { throw new Error("User rejected the request."); } };
  await assert.rejects(signBrowserLegacyBatch(requests(key, 2), rejected), /User rejected/);
});

test("a batch approval checks every buy's terms before the wallet is asked and returns signed bytes in order", async () => {
  const key = Keypair.generate(), wallet = key.publicKey.toBase58();
  const unsigned = [1, 2, 3].map(lamports => transfer(key, lamports));
  const items = (seen: number[]) => unsigned.map((transaction, index) => ({
    unsignedTransaction: transaction.serialize({ requireAllSignatures: false }).toString("base64"),
    verifyTerms: () => { seen.push(index); },
  }));
  const seen: number[] = [];
  const base = { wallet, expiresAtMs: Date.now() + 5_000, signal: new AbortController().signal, isCurrent: () => true };
  const signed = await authorizePreparedLegacyBatch({ ...base, items: items(seen), signTransactions: signAll(key) });
  assert.deepEqual(seen, [0, 1, 2]);
  assert.deepEqual(signed.map(bytes => Transaction.from(Buffer.from(bytes, "base64")).serializeMessage()), unsigned.map(transaction => transaction.serializeMessage()));

  let asked = false;
  const refuse = items([]);
  refuse[2]!.verifyTerms = () => { throw new Error("terms differ"); };
  await assert.rejects(authorizePreparedLegacyBatch({ ...base, items: refuse, signTransactions: async transactions => { asked = true; return signAll(key)(transactions); } }), /terms differ/);
  assert.equal(asked, false);
  await assert.rejects(authorizePreparedLegacyBatch({ ...base, expiresAtMs: Date.now() - 1, items: items([]), signTransactions: signAll(key) }), /expired/);
  const twice = items([]);
  twice[1] = twice[0]!;
  await assert.rejects(authorizePreparedLegacyBatch({ ...base, items: twice, signTransactions: signAll(key) }), /same transaction/);
});

test("a Wallet Standard wallet signs a batch in one call", async () => {
  const key = Keypair.generate();
  let calls = 0;
  const account = { address: key.publicKey.toBase58(), publicKey: key.publicKey.toBytes(), chains: ["solana:devnet"] as const, features: ["solana:signTransaction"] as const };
  const provider = standardWalletProvider({ version: "1.0.0", name: "Test wallet", icon: "data:image/svg+xml;base64,", chains: ["solana:devnet"], accounts: [account], features: {
    "standard:connect": { version: "1.0.0", connect: async () => ({ accounts: [account] }) },
    "standard:events": { version: "1.0.0", on: () => () => {} },
    "solana:signTransaction": { version: "1.0.0", supportedTransactionVersions: ["legacy"], signTransaction: async (...inputs) => {
      calls++;
      return inputs.map(({ chain, transaction }) => {
        assert.equal(chain, "solana:devnet");
        const signed = Transaction.from(transaction);
        signed.sign(key);
        return { signedTransaction: signed.serialize() };
      });
    } },
  } });
  await provider.connect();
  const signed = await signBrowserLegacyBatch(requests(key, 4), provider);
  assert.equal(calls, 1);
  assert.equal(signed.length, 4);
  assert.ok(signed.every(transaction => transaction.verifySignatures()));
});

const buy = (leg: number) => ({ leg, attemptId: `attempt-${leg}`, signedTransaction: "AA==", inputMicro: "1000000", transactionProof: true });
const held = (legs: number[], sendByMs = 10_000): SignedBatch => ({ basketId: "b", wallet: "w", size: 3, sendByMs, buys: legs.map(buy), statusChecks: 0 });
const view = (over: Partial<BatchView> = {}): BatchView => ({
  nowMs: 1_000, finished: false, busy: false, error: false, activeLeg: 0, activeReady: true, legNeedsDecision: false,
  needsStatusCheck: false, canPrepare: true, availabilityLoading: false, ...over,
});

test("signed buys are sent one at a time, only the one the basket expects next", () => {
  assert.deepEqual(nextBatchStep(held([0, 1, 2]), view()), { do: "send", buy: buy(0) });
  // The first buy is out and not confirmed: nothing else is sent until its status has been read.
  assert.deepEqual(nextBatchStep(held([1, 2]), view({ activeLeg: 0, activeReady: false, needsStatusCheck: true })), { do: "check_status" });
  assert.deepEqual(nextBatchStep(held([1, 2]), view({ busy: true, activeLeg: 1 })), { do: "wait" });
  assert.deepEqual(nextBatchStep(held([1, 2]), view({ activeLeg: 1 })), { do: "send", buy: buy(1) });
  // The last buy still gets its status read after it has left the list.
  assert.deepEqual(nextBatchStep(held([]), view({ activeLeg: 2, activeReady: false, needsStatusCheck: true })), { do: "check_status" });
  assert.deepEqual(nextBatchStep(held([]), view({ activeLeg: 2 })), { do: "done" });
  assert.deepEqual(nextBatchStep(held([2]), view({ finished: true })), { do: "done" });
});

test("anything unexpected stops the batch instead of sending the next buy", () => {
  assert.deepEqual(nextBatchStep(held([1, 2]), view({ activeLeg: 0, legNeedsDecision: true })), { do: "stop", reason: "failed" });
  assert.deepEqual(nextBatchStep(held([1, 2]), view({ activeLeg: 1, error: true })), { do: "stop", reason: "error" });
  assert.deepEqual(nextBatchStep(held([2]), view({ activeLeg: 1 })), { do: "stop", reason: "out_of_step" });
  assert.deepEqual(nextBatchStep(held([1, 2], 900), view({ activeLeg: 1 })), { do: "stop", reason: "expired" });
  assert.deepEqual(nextBatchStep(held([1]), view({ activeLeg: 1, canPrepare: false })), { do: "stop", reason: "unavailable" });
  assert.deepEqual(nextBatchStep(held([1]), view({ activeLeg: 1, canPrepare: false, availabilityLoading: true })), { do: "wait" });
  const stuck = held([1]);
  stuck.statusChecks = 12;
  assert.deepEqual(nextBatchStep(stuck, view({ needsStatusCheck: true })), { do: "stop", reason: "no_confirmation" });
});
