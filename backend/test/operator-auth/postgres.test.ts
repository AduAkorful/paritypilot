import { openDatabase } from "../../src/db.js";
import assert from "node:assert/strict";
import { createPrivateKey, sign } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import { PrismaClient } from "@prisma/client";
import { Keypair } from "@solana/web3.js";
import { bodyDigest, challengeMessage, OperatorAuth, PrismaChallengeStore } from "../../src/operator-auth/auth.js";

const url = process.env.PARITY_TEST_DATABASE_URL;
test("an operator challenge is consumed once by concurrent requests, and stays consumed for a new connection", { skip: !url && "set PARITY_TEST_DATABASE_URL to an isolated migrated test database" }, async () => {
  const a = openDatabase(url!);
  const b = openDatabase(url!);
  const key = Keypair.generate(), operator = key.publicKey.toBase58(), body = Buffer.from("{}");
  const authA = new OperatorAuth(new PrismaChallengeStore(a), "https://admin.example", (v) => v === operator);
  // One process holds one connection, so the race is between two requests on it; the second connection stands in for a restart.
  const authB = new OperatorAuth(new PrismaChallengeStore(a), "https://admin.example", (v) => v === operator);
  let id: string | undefined;
  try {
    const c = await authA.issue({ operator, method: "POST", path: "/catalog/refresh", bodyHash: bodyDigest(body) }); id = c.id;
    const privateKey = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(key.secretKey.subarray(0, 32))]), format: "der", type: "pkcs8" });
    const request = { operator, id: c.id, signature: sign(null, Buffer.from(challengeMessage(c)), privateKey).toString("base64"), method: "POST", path: c.path, body };
    const results = await Promise.all([authA.authorize(request), authB.authorize(request)]);
    assert.equal(results.filter((v) => v === operator).length, 1);
    assert.equal(results.filter((v) => v === null).length, 1);
    const restarted = new OperatorAuth(new PrismaChallengeStore(b), "https://admin.example", (v) => v === operator);
    assert.equal(await restarted.authorize(request), null);
  } finally {
    if (id) await a.operatorChallenge.deleteMany({ where: { id } });
    await Promise.all([a.$disconnect(), b.$disconnect()]);
  }
});

test("production server uses database-backed authorization and rejects public-key spoofing", { skip: !url && "set PARITY_TEST_DATABASE_URL to an isolated migrated test database" }, async () => {
  const { spawn } = await import("node:child_process");
  const { createServer } = await import("node:net");
  const temporary = createServer(); temporary.listen(0, "127.0.0.1"); await once(temporary, "listening");
  const bound = temporary.address(); if (!bound || typeof bound === "string") throw new Error("No test port");
  const port = bound.port; temporary.close(); await once(temporary, "close");
  const origin = `http://127.0.0.1:${port}`;
  const key = Keypair.generate(), operator = key.publicKey.toBase58(), group = Keypair.generate().publicKey.toBase58();
  const db = openDatabase(url!);
  const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], { cwd: process.cwd(), env: { ...process.env, PORT: String(port), DATABASE_URL: url!, CATALOG_STORE: "database", CATALOG_REFRESH: "0", OPERATOR_PUBKEYS: operator, OPERATOR_AUTH_AUDIENCE: origin, SOLANA_CLUSTER: "devnet", PREDICT_PROGRAM_ID: "GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y", PREDICT_COLLATERAL_MINT: "3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ" }, stdio: ["ignore", "pipe", "pipe"] });
  try {
    await new Promise<void>((resolve, reject) => {
      let output = "";
      const timer = setTimeout(() => reject(new Error(`Server startup timed out: ${output}`)), 15000);
      child.stdout.on("data", (chunk) => { output += String(chunk); if (output.includes("operator auth configured")) { clearTimeout(timer); resolve(); } });
      child.stderr.on("data", (chunk) => { output += String(chunk); });
      child.once("error", (error) => { clearTimeout(timer); reject(error); });
      child.once("exit", (code) => { clearTimeout(timer); reject(new Error(`Server exited ${code}: ${output}`)); });
    });
    const raw = Buffer.from(JSON.stringify({ groupAddress: group, source: "controlled_demo" }));
    const spoof = await fetch(`${origin}/catalog/register`, { method: "POST", headers: { "content-type": "application/json", "x-operator-pubkey": operator }, body: raw });
    assert.equal(spoof.status, 403);
    const challengeResponse = await fetch(`${origin}/operator/challenge`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ operator, method: "POST", path: "/catalog/register", bodyHash: bodyDigest(raw) }) });
    assert.equal(challengeResponse.status, 200);
    const { challenge } = await challengeResponse.json() as { challenge: import("../../src/operator-auth/auth.js").Challenge };
    const privateKey = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(key.secretKey.subarray(0, 32))]), format: "der", type: "pkcs8" });
    const signature = sign(null, Buffer.from(challengeMessage(challenge)), privateKey).toString("base64");
    const options = { method: "POST", headers: { "content-type": "application/json", "x-operator-pubkey": operator, "x-operator-challenge": challenge.id, "x-operator-signature": signature }, body: raw };
    assert.equal((await fetch(`${origin}/catalog/register`, options)).status, 200);
    assert.equal((await fetch(`${origin}/catalog/register`, options)).status, 403);
    assert.equal((await db.catalogGroup.findUnique({ where: { groupAddress: group } }))?.source, "controlled_demo");
  } finally {
    child.kill("SIGTERM");
    if (child.exitCode === null && child.signalCode === null) await once(child, "exit");
    await db.approvalEvent.deleteMany({ where: { groupAddress: group } });
    await db.catalogGroup.deleteMany({ where: { groupAddress: group } });
    await db.operatorChallenge.deleteMany({ where: { operator } });
    await db.$disconnect();
  }
});
