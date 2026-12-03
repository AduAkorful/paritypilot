import test from "node:test";
import assert from "node:assert/strict";
import { createPublicKey, verify } from "node:crypto";
import { Keypair } from "@solana/web3.js";
import { SETTLEMENT_AUTH_PREFIX } from "@paritypilot/domain/wallet-settlement";
import { signGuestRead, signGuestBasket, signGuestSettlement } from "../../src/wallet/read-auth.js";
import { currentSettlementRead, requestWalletSettlement, settlementChallengeMessage, settlementReadFresh } from "../../src/wallet/settlement-auth.js";
test("settlement message signing is local, purpose-specific and rejects challenge tampering", async () => {
  const key = Keypair.generate(), now = Date.now();
  const c = { wallet: key.publicKey.toBase58(), id: "a".repeat(43), bodyHash: "b".repeat(64), audience: "https://settlement.example", cluster: "devnet" as const, expiresAt: new Date(now + 120000).toISOString() };
  const expected = { wallet: c.wallet, audience: c.audience, bodyHash: c.bodyHash }, message = settlementChallengeMessage(c, expected, now);
  assert.ok(message.startsWith(SETTLEMENT_AUTH_PREFIX)); assert.ok(message.includes("Path: /wallet/settlement"));
  const signature = await signGuestSettlement(key.secretKey, message);
  const publicKey = createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), key.publicKey.toBuffer()]), format: "der", type: "spki" });
  assert.equal(verify(null, Buffer.from(message), publicKey, signature), true);
  await assert.rejects(signGuestRead(key.secretKey, message)); await assert.rejects(signGuestBasket(key.secretKey, message)); await assert.rejects(signGuestSettlement(key.secretKey, "submit a claim"));
  for (const patch of [{ wallet: "other" }, { bodyHash: "c".repeat(64) }, { audience: "https://other.example" }, { cluster: "mainnet-beta" as "devnet" }]) assert.throws(() => settlementChallengeMessage({ ...c, ...patch }, expected, now));
  assert.throws(() => settlementChallengeMessage(c, expected, now + 120000));
});
test("wallet changes, reconnects, selected legs, and stale data cannot reuse a settlement read", () => {
  const session = { publicKey: "wallet" }, result = { wallet: "wallet", group: "group", market: "market", legIndex: 1 };
  assert.equal(currentSettlementRead(session, session, result, result), true);
  for (const current of [null, { publicKey: "wallet" }, { publicKey: "other" }]) assert.equal(currentSettlementRead(session, current, result, result), false);
  for (const patch of [{ group: "other" }, { market: "other" }, { legIndex: 2 }]) assert.equal(currentSettlementRead(session, session, result, { ...result, ...patch }), false);
  assert.equal(settlementReadFresh(115, 100, 115), true); assert.equal(settlementReadFresh(115, 100, 116), false);
  assert.equal(settlementReadFresh(115, 100, 99), false); assert.equal(settlementReadFresh(116, 100, 105), false); assert.equal(settlementReadFresh(undefined, null, 105), false);
});
test("aborted settlement verification sends no signed read, receipt or private key", async () => {
  const original = globalThis.fetch, controller = new AbortController(); let calls = 0;
  globalThis.fetch = async (_url, options) => {
    calls += 1; const data = JSON.parse(String(options?.body));
    assert.deepEqual(Object.keys(data).sort(), ["bodyHash", "wallet"]);
    return new Response(JSON.stringify({ challenge: { ...data, id: "a".repeat(43), audience: "http://localhost:4191", cluster: "devnet", expiresAt: new Date(Date.now() + 60000).toISOString() } }));
  };
  try {
    await assert.rejects(requestWalletSettlement({ backend: "http://localhost:4191", wallet: "wallet", group: "group", market: "market", legIndex: 1, signal: controller.signal, sign: async () => { controller.abort(); return new Uint8Array(64); } }));
    assert.equal(calls, 1);
  } finally { globalThis.fetch = original; }
});
