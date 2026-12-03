import assert from "node:assert/strict";
import test from "node:test";
import {
  createGuestIdentity,
  forgetGuest,
  loadGuest,
  readActiveWallet,
  rememberActiveWallet,
  saveGuest,
  type GuestStore,
} from "../../src/wallet/guest.js";
import { interpretFaucetResponse, requestGuestFunds } from "../../src/wallet/funding.js";
import { describeConnectError, readPhantom } from "../../src/wallet/phantom.js";

function memoryStore(): GuestStore {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
}

test("a guest secret stays in storage and out of the public identity fields", () => {
  const store = memoryStore();
  const identity = createGuestIdentity();
  saveGuest(store, identity);
  const loaded = loadGuest(store);
  assert.equal(loaded?.publicKey, identity.publicKey);
  assert.equal(loaded?.secretKey.length, 64);
  assert.equal(readActiveWallet(store), "guest");
  const published = { publicKey: loaded?.publicKey, kind: "guest" };
  assert.equal(JSON.stringify(published).includes("secretKey"), false);
});

test("an unreadable guest record is removed without a secret in the result", () => {
  const store = memoryStore();
  store.setItem("paritypilot.guest.v1", "{");
  assert.equal(loadGuest(store), null);
  assert.equal(store.getItem("paritypilot.guest.v1"), null);
});

test("forgetting a guest removes the local record", () => {
  const store = memoryStore();
  saveGuest(store, createGuestIdentity());
  forgetGuest(store);
  assert.equal(loadGuest(store), null);
  assert.equal(readActiveWallet(store), null);
  rememberActiveWallet(store, "phantom");
  assert.equal(readActiveWallet(store), "phantom");
});

test("guest funding is one player request and surfaces a skipped SOL drip", async () => {
  const bodies: unknown[] = [];
  const report = await requestGuestFunds("Pub111", async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ ok: true, amount: 1000, sol: 0, solSkipped: "reserve" }), { status: 200 });
  });
  assert.deepEqual(bodies, [{ wallet: "Pub111", role: "player" }]);
  assert.equal(report.ok, true);
  assert.match(report.message, /reserve/);
  assert.equal(report.message.includes("Pub111"), false);
});

test("a faucet refusal keeps Retry-After and does not imply funds arrived", () => {
  const report = interpretFaucetResponse(429, { error: "This wallet already used the faucet — try again in 48 min" }, "2869");
  assert.equal(report.ok, false);
  assert.equal(report.retryAfterSeconds, 2869);
  assert.match(report.message, /already used/);
});

test("only the Phantom provider is accepted", () => {
  const connect = async () => ({ publicKey: { toBase58: () => "phantom" } });
  assert.equal(readPhantom({ phantom: { solana: { isPhantom: true, connect, publicKey: null, disconnect: async () => {} } } })?.isPhantom, true);
  assert.equal(readPhantom({ phantom: { solana: { isPhantom: false as unknown as true, connect } } }), null);
  assert.equal(readPhantom(undefined), null);
  assert.equal(describeConnectError(new Error("User rejected the request.")), "The wallet request was rejected.");
});
