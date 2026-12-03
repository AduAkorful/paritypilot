import test from "node:test";
import assert from "node:assert/strict";
import { createPublicKey, verify } from "node:crypto";
import { Keypair } from "@solana/web3.js";
import { walletBasketMessage, BASKET_AUTH_PREFIX } from "@paritypilot/domain/wallet-basket";
import { basketChallengeMessage, requestBasketTracking } from "../../src/wallet/basket-auth.js";
import { signGuestBasket, signGuestRead } from "../../src/wallet/read-auth.js";
test("basket authorization has a separate purpose, signs locally, and rejects tampering", async () => {
 const key = Keypair.generate(), now = Date.now();
 const c = { id: "a".repeat(43), wallet: key.publicKey.toBase58(), bodyHash: "b".repeat(64), audience: "https://tracking.example", cluster: "devnet" as const, expiresAt: new Date(now + 120000).toISOString() };
 const expected = { wallet: c.wallet, bodyHash: c.bodyHash, audience: c.audience };
 const message = basketChallengeMessage(c, expected, now);
 assert.ok(message.startsWith(BASKET_AUTH_PREFIX)); assert.ok(message.includes("Path: /wallet/baskets"));
 const signature = await signGuestBasket(key.secretKey, message);
 const publicKey = createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), key.publicKey.toBuffer()]), format: "der", type: "spki" });
 assert.equal(verify(null, Buffer.from(walletBasketMessage(c)), publicKey, signature), true);
 await assert.rejects(signGuestRead(key.secretKey, message)); await assert.rejects(signGuestBasket(key.secretKey, "send a transaction"));
 for (const patch of [{ wallet: "other" }, { bodyHash: "c".repeat(64) }, { audience: "https://other.example" }, { cluster: "mainnet-beta" as "devnet" }]) assert.throws(() => basketChallengeMessage({ ...c, ...patch }, expected, now));
 assert.throws(() => basketChallengeMessage(c, expected, now + 120000));
});
test("tracking request binds exact body, sends no secrets, and refuses cancelled or invalid signatures", async () => {
 const key = Keypair.generate(), wallet = key.publicKey.toBase58(), original = globalThis.fetch;
 let calls = 0; const body = { action: "list" };
 globalThis.fetch = async (_url, options) => {
  calls += 1;
  const data = JSON.parse(String(options?.body));
  if (calls % 2 === 1) {
   assert.deepEqual(Object.keys(data).sort(), ["bodyHash", "wallet"]);
   return new Response(JSON.stringify({ challenge: { ...data, id: "a".repeat(43), audience: "http://localhost:4191", cluster: "devnet", expiresAt: new Date(Date.now() + 60000).toISOString() } }));
  }
  assert.deepEqual(data, body);
  assert.equal(Object.keys(options?.headers ?? {}).includes("secret"), false);
  return new Response(JSON.stringify({ wallet, baskets: [] }));
 };
 try {
  const input = { backend: "http://localhost:4191", wallet, body, signal: new AbortController().signal, sign: (message: string) => signGuestBasket(key.secretKey, message) };
  assert.equal((await requestBasketTracking(input)).wallet, wallet); assert.equal(calls, 2);
  const controller = new AbortController();
  await assert.rejects(requestBasketTracking({ ...input, signal: controller.signal, sign: async () => { controller.abort(); return new Uint8Array(64); } }));
  assert.equal(calls, 3);
  calls = 0;
  let isCurrent = true;
  await assert.rejects(requestBasketTracking({
    ...input, isCurrent: () => isCurrent, sign: async message => {
      const signature = await input.sign(message);
      isCurrent = false;
      return signature;
    },
  }), /session changed/);
  assert.equal(calls, 1);
  calls = 0;
  await assert.rejects(requestBasketTracking({ ...input, sign: async () => new Uint8Array(1) })); assert.equal(calls, 1);
  await assert.rejects(requestBasketTracking({ ...input, backend: "http://tracking.example" })); assert.equal(calls, 1);
 } finally { globalThis.fetch = original; }
});

test("basket observation freshness rejects future, expired and malformed snapshots", async () => {
 const { basketObservationFresh } = await import("../../src/wallet/basket-auth.js");
 assert.equal(basketObservationFresh(100,100),true);assert.equal(basketObservationFresh(100,115),true);assert.equal(basketObservationFresh(100,116),false);assert.equal(basketObservationFresh(100,99),false);assert.equal(basketObservationFresh(undefined,100),false);assert.equal(basketObservationFresh(NaN,100),false);
});

test("an incomplete acquisition warning remains applicable while another leg is pending", async () => {
 const { hasIncompleteAcquisitions } = await import("../../src/wallet/basket-auth.js");
 assert.equal(hasIncompleteAcquisitions([{status:"reconciled"},{status:"submitted"},{status:"pending"}]),true);
 assert.equal(hasIncompleteAcquisitions([{status:"reconciled"},{status:"failed"},{status:"pending"}]),true);
 assert.equal(hasIncompleteAcquisitions([{status:"reconciled"},{status:"reconciled"},{status:"reconciled"}]),false);
 assert.equal(hasIncompleteAcquisitions([{status:"pending"},{status:"pending"},{status:"pending"}]),false);
});
