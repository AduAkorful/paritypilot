import assert from "node:assert/strict";
import test from "node:test";
import {
  SENDS_ENABLED,
  canRequestFunds,
  formatLamports,
  formatMusdcMicro,
  pendingAfterWalletChange,
  sendRefusal,
  toPublicSession,
  type PendingWalletAction,
} from "../src/wallet.js";

const expected = {
  expectedProgramId: "program",
  expectedCollateralMint: "mint",
};

const pending: PendingWalletAction[] = [
  { id: "trade-1", walletPublicKey: "guest-a" },
  { id: "trade-2", walletPublicKey: "other" },
];

test("SOL and mUSDC format from integer units", () => {
  assert.equal(formatLamports(0n), "0");
  assert.equal(formatLamports(1_500_000_000n), "1.5");
  assert.equal(formatLamports(20_000_000n), "0.02");
  assert.equal(formatMusdcMicro(0n), "0");
  assert.equal(formatMusdcMicro(1_000_000n), "1");
  assert.equal(formatMusdcMicro(1n), "0.000001");
});

test("a wallet change drops unapproved actions and the same wallet keeps its own", () => {
  const guest = toPublicSession("guest-a", "guest");
  assert.deepEqual(pendingAfterWalletChange(guest, guest, pending), [pending[0]]);
  assert.deepEqual(pendingAfterWalletChange(guest, toPublicSession("phantom-b", "phantom"), pending), []);
  assert.deepEqual(pendingAfterWalletChange(guest, null, pending), []);
  assert.deepEqual(pendingAfterWalletChange(null, guest, pending), []);
});

test("public session fields do not include a secret", () => {
  const session = toPublicSession("abc", "guest");
  assert.deepEqual(Object.keys(session).sort(), ["cluster", "connectionState", "kind", "publicKey"]);
});

test("compatibility matrix refuses sends for guest and phantom", () => {
  assert.equal(SENDS_ENABLED, false);
  for (const kind of ["guest", "phantom"] as const) {
    const reason = sendRefusal({
      ...expected,
      cluster: "devnet",
      programId: "program",
      collateralMint: "mint",
      session: toPublicSession("wallet", kind),
    });
    assert.match(reason, /Sends stay off/);
  }
});

test("mainnet, the wrong mint, and a disconnected wallet are refused before a send", () => {
  const session = toPublicSession("wallet", "phantom");
  assert.match(sendRefusal({ ...expected, cluster: "mainnet-beta", programId: "program", collateralMint: "mint", session }), /not devnet/);
  assert.match(
    sendRefusal({ ...expected, cluster: "devnet", programId: "program", collateralMint: "mainnet-usdc", session }),
    /not devnet mUSDC/,
  );
  assert.match(sendRefusal({ ...expected, cluster: "devnet", programId: "other", collateralMint: "mint", session }), /PREDICT/);
  assert.match(sendRefusal({ ...expected, cluster: "devnet", programId: "program", collateralMint: "mint", session: null }), /connected devnet wallet/);
});

test("faucet requests wait out Retry-After and an in-flight request", () => {
  assert.equal(canRequestFunds({ inFlight: true, retryAfterUnix: null, nowUnix: 10 }), false);
  assert.equal(canRequestFunds({ inFlight: false, retryAfterUnix: 20, nowUnix: 19 }), false);
  assert.equal(canRequestFunds({ inFlight: false, retryAfterUnix: 20, nowUnix: 20 }), true);
});
