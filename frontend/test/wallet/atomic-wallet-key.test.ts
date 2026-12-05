import assert from "node:assert/strict";
import test from "node:test";
import { atomicWalletKey } from "../../src/wallet/market-availability";

test("atomic measurement keys match the HOSTED_ATOMIC_WALLETS format", () => {
  assert.equal(atomicWalletKey(null), null);
  assert.equal(atomicWalletKey({ kind: "guest" }), "guest");
  assert.equal(atomicWalletKey({ kind: "phantom", walletName: "Phantom" }), "phantom");
  assert.equal(atomicWalletKey({ kind: "external", walletName: "Solflare" }), "solflare");
  assert.equal(atomicWalletKey({ kind: "external", walletName: "Backpack Wallet!" }), "backpack-wallet");
  assert.equal(atomicWalletKey({ kind: "external" }), null);
  for (const key of ["guest", "phantom", "solflare", "backpack-wallet"]) assert.match(key, /^[a-z0-9-]{1,32}$/);
});
