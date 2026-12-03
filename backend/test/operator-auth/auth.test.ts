import { reviewQuoteFixture } from "../catalog/quote-fixture.js";
import assert from "node:assert/strict";
import { createPrivateKey, sign } from "node:crypto";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { once } from "node:events";
import test from "node:test";
import { Keypair } from "@solana/web3.js";
import { CatalogService } from "../../src/catalog/service.js";
import { MemoryCatalogStore } from "../../src/catalog/store.js";
import { createCatalogHandler } from "../../src/server.js";
import { bodyDigest, challengeMessage, OperatorAuth, validAudience, type Challenge, type ChallengeStore } from "../../src/operator-auth/auth.js";

class MemoryChallenges implements ChallengeStore {
  rows = new Map<string, Challenge>();
  async create(c: Challenge) { this.rows.set(c.id, structuredClone(c)); }
  async get(id: string) { return structuredClone(this.rows.get(id) ?? null); }
  async consume(id: string, now: Date) { const c = this.rows.get(id); if (!c || Date.parse(c.expiresAt) <= now.getTime()) return false; this.rows.delete(id); return true; }
}
const priv = (key: Keypair) => createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(key.secretKey.subarray(0, 32))]), format: "der", type: "pkcs8" });
const sig = (key: Keypair, c: Challenge) => sign(null, Buffer.from(challengeMessage(c)), priv(key)).toString("base64");
const request = (key: Keypair, c: Challenge, body: Buffer) => ({ operator: key.publicKey.toBase58(), id: c.id, signature: sig(key, c), method: c.method, path: c.path, body });
const route = "/catalog/register";

test("signed challenges bind every action field and are single use", async () => {
  const key = Keypair.generate(), other = Keypair.generate(), operator = key.publicKey.toBase58();
  let now = new Date("2026-11-18T12:00:00.000Z");
  const auth = new OperatorAuth(new MemoryChallenges(), "https://admin.example", (value) => value === operator, () => now);
  const body = Buffer.from('{"source":"controlled_demo"}');
  const c = await auth.issue({ operator, method: "POST", path: route, bodyHash: bodyDigest(body) });
  const input = request(key, c, body);
  assert.equal(await auth.authorize({ ...input, body: Buffer.from("{}") }), null);
  assert.equal(await auth.authorize({ ...input, path: "/catalog/refresh" }), null);
  assert.equal(await auth.authorize({ ...input, method: "GET" }), null);
  assert.equal(await auth.authorize({ ...input, signature: sig(other, c) }), null);
  assert.equal(await auth.authorize({ ...input, operator: other.publicKey.toBase58() }), null);
  const concurrent = await Promise.all([auth.authorize(input), auth.authorize(input)]);
  assert.deepEqual(concurrent.sort(), [null, operator].sort());
  assert.equal(await auth.authorize(input), null);
  const expired = await auth.issue({ operator, method: "POST", path: route, bodyHash: bodyDigest(body) });
  now = new Date(now.getTime() + 120_000);
  assert.equal(await auth.authorize(request(key, expired, body)), null);
  await assert.rejects(auth.issue({ operator: other.publicKey.toBase58(), method: "POST", path: route, bodyHash: bodyDigest(body) }));
  assert.equal(validAudience("http://example.com"), false);
});

test("wrong audience, cluster and unavailable storage fail closed", async () => {
  const key = Keypair.generate(), operator = key.publicKey.toBase58(), store = new MemoryChallenges();
  const auth = new OperatorAuth(store, "https://admin.example", (v) => v === operator);
  const body = Buffer.from("{}");
  const c = await auth.issue({ operator, method: "POST", path: route, bodyHash: bodyDigest(body) });
  store.rows.set(c.id, { ...c, audience: "https://other.example" });
  assert.equal(await auth.authorize(request(key, c, body)), null);
  store.rows.set(c.id, { ...c, cluster: "mainnet" as "devnet" });
  assert.equal(await auth.authorize(request(key, c, body)), null);
  const broken: ChallengeStore = { create: async () => { throw new Error("db unavailable"); }, get: async () => { throw new Error("db unavailable"); }, consume: async () => { throw new Error("db unavailable"); } };
  await assert.rejects(new OperatorAuth(broken, "https://admin.example", () => true).authorize(request(key, c, body)));
});

test("HTTP rejects spoofed headers and the local signing CLI authorizes a reviewed action", async () => {
  const key = Keypair.generate(), operator = key.publicKey.toBase58();
  const catalog = new CatalogService(new MemoryCatalogStore(), { programId: "program", collateralMint: "mint" }, "memory");
  const listener = createServer();
  listener.listen(0, "127.0.0.1"); await once(listener, "listening");
  const address = listener.address(); if (!address || typeof address === "string") throw new Error("No listening address");
  const origin = `http://127.0.0.1:${address.port}`;
  const auth = new OperatorAuth(new MemoryChallenges(), origin, (v) => v === operator);
  let refreshes = 0;
  listener.on("request", createCatalogHandler({ service: catalog, cluster: "devnet", auth, isOperator: (v) => v === operator, refresh: async () => { refreshes += 1; } }));
  const dir = await mkdtemp(path.join(tmpdir(), "parity-operator-test-"));
  const keyPath = path.join(dir, "operator.json"), bodyPath = path.join(dir, "body.json");
  const group = Keypair.generate().publicKey.toBase58();
  try {
    const body = JSON.stringify({ groupAddress: group, source: "controlled_demo" });
    await writeFile(keyPath, JSON.stringify(Array.from(key.secretKey)), { mode: 0o600 });
    await writeFile(bodyPath, body);
    const spoof = await fetch(`${origin}${route}`, { method: "POST", headers: { "content-type": "application/json", "x-operator-pubkey": operator }, body });
    assert.equal(spoof.status, 403);
    assert.equal(await catalog.get(group), null);
    const child = spawn(process.execPath, ["--import", "tsx", "../scripts/operator.ts", "--url", origin, "--keypair", keyPath, "--path", route, "--body", bodyPath], { cwd: process.cwd(), stdio: ["pipe", "pipe", "pipe"] });
    let output = ""; child.stdout.on("data", (chunk) => { output += String(chunk); if (output.includes("Type AUTHORIZE")) child.stdin.end("AUTHORIZE\n"); });
    child.stderr.on("data", (chunk) => { output += String(chunk); });
    const [code] = await once(child, "close");
    assert.equal(code, 0, output);
    assert.match(output, /HTTP 200/);
    assert.equal((await catalog.get(group))?.source, "controlled_demo");
    assert.equal((await catalog.approvals(group))[0]?.actor, operator);
    const signed = async (action: string, data: unknown, repeat = false) => {
      const raw = Buffer.from(JSON.stringify(data));
      const challengeResponse = await fetch(`${origin}/operator/challenge`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ operator, method: "POST", path: action, bodyHash: bodyDigest(raw) }) });
      assert.equal(challengeResponse.status, 200);
      const { challenge } = await challengeResponse.json() as { challenge: Challenge };
      const options = { method: "POST", headers: { "content-type": "application/json", "x-operator-pubkey": operator, "x-operator-challenge": challenge.id, "x-operator-signature": sig(key, challenge) }, body: raw };
      return repeat ? Promise.all([fetch(`${origin}${action}`, options), fetch(`${origin}${action}`, options)]) : [await fetch(`${origin}${action}`, options)];
    };
    const replay = await signed("/catalog/refresh", {}, true);
    assert.deepEqual(replay.map((r) => r.status).sort(), [200, 403]);
    assert.equal(refreshes, 1);
    const now = Math.floor(Date.now() / 1000), end = now + 3600;
    await catalog.applyRead([{ programId: "program", groupAddress: group, authority: "authority", groupId: "1", name: "Demo", startUnix: now - 10, endUnix: end, resolved: false, winningLeg: 255, slot: "1", observedAtUnix: now, legs: ["a", "b", "c"].map((address) => ({ address, groupAddress: group, collateralMint: "mint", endUnix: end, resolved: false, label: address })) }], now, false);
    await catalog.attachQuotes([reviewQuoteFixture((await catalog.get(group))!.observation!)]);
    const basis = async () => {
      const row = (await catalog.get(group))!;
      return { decisionVersion: row.decisionVersion, observedFingerprint: row.latest?.fingerprint };
    };
    assert.equal((await signed(`/catalog/${group}/decision`, { ...await basis(), status: "approved", rulesNote: "Reviewed rules", riskNote: "Devnet", reviewEvidence: { authority: "authority", deadlineUnix: end, outcomes: ["a", "b", "c"].map(legAddress => ({ legAddress, definition: legAddress })), normalResolution: "One outcome wins", settlementEvidence: "Test fixture results", cancellationRules: "Cancel if abandoned", rulesSource: "https://example.com/test-fixture-rules" } }))[0]?.status, 200);
    assert.equal((await catalog.get(group))?.approvalStatus, "approved");
    assert.equal((await signed(`/catalog/${group}/decision`, { ...await basis(), status: "suspended", rulesNote: "", riskNote: "Review" }))[0]?.status, 200);
    assert.equal((await catalog.get(group))?.approvalStatus, "suspended");
  } finally { await rm(dir, { recursive: true, force: true }); listener.close(); await once(listener, "close"); }
});

test("administrative routes fail closed when authentication is unavailable", async () => {
  const catalog = new CatalogService(new MemoryCatalogStore(), { programId: "program", collateralMint: "mint" }, "memory");
  const listener = createServer(createCatalogHandler({ service: catalog, cluster: "devnet", auth: null, isOperator: () => true, refresh: async () => { throw new Error("must not execute"); } }));
  listener.listen(0, "127.0.0.1"); await once(listener, "listening");
  const address = listener.address(); if (!address || typeof address === "string") throw new Error("No listening address");
  const origin = `http://127.0.0.1:${address.port}`;
  try {
    assert.equal((await fetch(`${origin}/catalog`)).status, 200);
    for (const action of ["/catalog/register", "/catalog/refresh", `/catalog/${Keypair.generate().publicKey.toBase58()}/decision`, "/operator/challenge"]) {
      assert.equal((await fetch(`${origin}${action}`, { method: "POST", headers: { "content-type": "application/json", "x-operator-pubkey": "anything" }, body: "{}" })).status, 503);
    }
  } finally { listener.close(); await once(listener, "close"); }
});

test("revoked operators and challenges expiring before consumption are rejected", async () => {
  const key = Keypair.generate(), operator = key.publicKey.toBase58(), body = Buffer.from("{}");
  let allowed = true, now = new Date("2026-11-18T12:00:00.000Z");
  const store = new MemoryChallenges();
  const auth = new OperatorAuth(store, "https://admin.example", () => allowed, () => now);
  const c = await auth.issue({ operator, method: "POST", path: route, bodyHash: bodyDigest(body) });
  allowed = false;
  assert.equal(await auth.authorize(request(key, c, body)), null);
  allowed = true;
  const get = store.get.bind(store);
  store.get = async (id) => { const row = await get(id); now = new Date("2026-11-18T12:02:00.000Z"); return row; };
  assert.equal(await auth.authorize(request(key, c, body)), null);
});
