import test from "node:test";
import assert from "node:assert/strict";
import { Keypair, SystemProgram, Transaction } from "@solana/web3.js";
import { toPublicSession, type WalletKind } from "@paritypilot/domain/wallet";
import { DEVNET_GENESIS_HASH, DEVNET_MUSDC_MINT, MAINNET_GENESIS_HASH, PREDICT_PROGRAM_ID } from "@paritypilot/protocol/network";
import { walletClaimMessage, walletSettlementMessage } from "@paritypilot/domain/wallet-settlement";
import { bindWalletExecution } from "../../src/wallet/execution-authorization.js";
import { signGuestClaim, signGuestSettlement } from "../../src/wallet/read-auth.js";
import type { PhantomProvider } from "../../src/wallet/phantom.js";

function connected(kind: WalletKind) {
  const key = Keypair.generate();
  const session = toPublicSession(key.publicKey.toBase58(), kind);
  let current = session;
  const abort = new AbortController();
  const transaction = new Transaction({
    feePayer: key.publicKey, recentBlockhash: Keypair.generate().publicKey.toBase58(),
  }).add(SystemProgram.transfer({ fromPubkey: key.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 0 }));
  const binding: Parameters<typeof bindWalletExecution>[0] = {
    session,
    currentSession: () => current,
    guestSecret: () => key.secretKey,
    browserProvider: () => null,
    backend: "http://127.0.0.1:4198",
    signal: abort.signal,
    network: { cluster: "devnet", rpcUrl: "http://127.0.0.1:8899", programId: PREDICT_PROGRAM_ID, collateralMint: DEVNET_MUSDC_MINT },
    readGenesisHash: async () => DEVNET_GENESIS_HASH,
    signPurpose: async (message, purpose, expected) => {
      assert.equal(purpose, "claims");
      assert.equal(expected, session);
      return signGuestClaim(key.secretKey, message);
    },
  };
  return { key, session, binding, abort, transaction, reconnect: () => { current = { ...session }; } };
}

test("Guest authorization binds claim messages and transactions to the captured session", async () => {
  const wallet = connected("guest");
  const auth = bindWalletExecution(wallet.binding);
  const challenge = {
    id: "unused", audience: wallet.binding.backend, wallet: wallet.session.publicKey, cluster: "devnet" as const,
    bodyHash: "unused", expiresAt: new Date().toISOString(),
  };
  const claim = walletClaimMessage(challenge);
  const settlement = walletSettlementMessage(challenge);
  assert.equal((await auth.claims.sign(claim)).length, 64);
  await assert.rejects(auth.claims.sign(settlement), /Invalid wallet read message/);
  await assert.rejects(signGuestSettlement(wallet.key.secretKey, claim), /Invalid wallet read message/);
  const signed = await auth.signTransaction(wallet.transaction);
  assert(signed.verifySignatures());
  assert.deepEqual(signed.serializeMessage(), wallet.transaction.serializeMessage());
  wallet.reconnect();
  assert.equal(auth.isCurrent(), false);
  await assert.rejects(auth.claims.sign(claim), /session changed/);
  await assert.rejects(auth.signTransaction(wallet.transaction), /session changed/);
});

test("execution rejects a remote backend and a mismatched RPC genesis", async () => {
  const wallet = connected("guest");
  assert.throws(() => bindWalletExecution({ ...wallet.binding, backend: "https://example.com" }), /loopback/);
  const auth = bindWalletExecution({ ...wallet.binding, readGenesisHash: async () => MAINNET_GENESIS_HASH });
  await assert.rejects(auth.signTransaction(wallet.transaction), /genesis hash/);
});

test("Phantom authorization discards a signature after the captured session is aborted", async () => {
  const wallet = connected("phantom");
  const provider: PhantomProvider = {
    isPhantom: true, publicKey: wallet.key.publicKey,
    connect: async () => ({ publicKey: wallet.key.publicKey }), disconnect: async () => {},
    signTransaction: async transaction => {
      transaction.sign(wallet.key);
      wallet.abort.abort();
      return transaction;
    },
  };
  const auth = bindWalletExecution({ ...wallet.binding, browserProvider: () => provider });
  await assert.rejects(auth.signTransaction(wallet.transaction), /session changed/);
});

test("a wallet change during the devnet check prevents the Phantom prompt", async () => {
  const wallet = connected("phantom");
  const provider: PhantomProvider = {
    isPhantom: true, publicKey: wallet.key.publicKey,
    connect: async () => ({ publicKey: wallet.key.publicKey }), disconnect: async () => {},
    signTransaction: async () => { assert.fail("Wallet prompt after account change."); },
  };
  const auth = bindWalletExecution({
    ...wallet.binding, browserProvider: () => provider, readGenesisHash: async () => {
      wallet.reconnect();
      return DEVNET_GENESIS_HASH;
    },
  });
  await assert.rejects(auth.signTransaction(wallet.transaction), /session changed/);
});

test("a preview that expires during the devnet check prevents the Phantom prompt", async () => {
  const wallet = connected("phantom");
  const provider: PhantomProvider = {
    isPhantom: true, publicKey: wallet.key.publicKey,
    connect: async () => ({ publicKey: wallet.key.publicKey }), disconnect: async () => {},
    signTransaction: async () => { assert.fail("Wallet prompt after preparation expiry."); },
  };
  let unexpired = true;
  const auth = bindWalletExecution({
    ...wallet.binding, browserProvider: () => provider, readGenesisHash: async () => {
      unexpired = false;
      return DEVNET_GENESIS_HASH;
    },
  });
  await assert.rejects(auth.signTransaction(wallet.transaction, () => unexpired), /preparation expired/);
});
