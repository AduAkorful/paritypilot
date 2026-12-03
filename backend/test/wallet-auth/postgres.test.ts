import test from "node:test";
import assert from "node:assert/strict";
import { createPrivateKey, sign } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { PrismaClient } from "@prisma/client";
import { Keypair } from "@solana/web3.js";
import { walletReadMessage, type WalletReadChallenge } from "@paritypilot/domain";
import { WALLET_READ_SESSION_MS, walletReadSessionMessage } from "@paritypilot/domain/wallet-read";
import { bodyDigest } from "../../src/operator-auth/auth.js";
import { WalletReadAuth } from "../../src/wallet-auth/auth.js";
import { walletRoutes } from "../../src/wallet-auth/http.js";
import { createCatalogHandler } from "../../src/server.js";
import { CatalogService } from "../../src/catalog/service.js";
import { MemoryCatalogStore } from "../../src/catalog/store.js";
import { basketRoutes } from "../../src/execution/http.js";
import type { BasketTrackingService } from "../../src/execution/tracking.js";

const url = process.env.PARITY_TEST_DATABASE_URL;
function signature(key: Keypair, c: WalletReadChallenge, message = walletReadMessage(c)) {
 const k = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(key.secretKey.subarray(0,32))]), format: "der", type: "pkcs8" });
 return sign(null, Buffer.from(message), k).toString("base64");
}
test("wallet reads bind owner, body and purpose, consume once, and survive verifier restart", { skip: !url }, async () => {
 const db = new PrismaClient({ datasources: { db: { url: url! } } });
 const a = Keypair.generate(), b = Keypair.generate(), wallet = a.publicKey.toBase58();
 let now = new Date(); const clock = () => now;
 const auth = new WalletReadAuth(db, "https://portfolio.example", clock);
 const body = Buffer.from(JSON.stringify({ market: Keypair.generate().publicKey.toBase58(), mode: "older" }));
 try {
  const c = await auth.issue(wallet, bodyDigest(body));
  const req = { wallet, id: c.id, signature: signature(a,c), body };
  assert.equal(await auth.authorize({ ...req, wallet: b.publicKey.toBase58() }), null);
  assert.equal(await auth.authorize({ ...req, body: Buffer.from("{}") }), null);
  assert.equal(await auth.authorize({ ...req, signature: signature(a,c,"ParityPilot operator authorization v1") }), null);
  const concurrent = await Promise.all([auth.authorize(req), new WalletReadAuth(db,"https://portfolio.example",clock).authorize(req)]);
  assert.equal(concurrent.filter(v=>v===wallet).length,1); assert.equal(await auth.authorize(req),null);
  const expired = await auth.issue(wallet, bodyDigest(body)); now = new Date(now.getTime()+120000);
  assert.equal(await auth.authorize({ wallet, id: expired.id, signature: signature(a,expired), body }), null);
 } finally { await db.walletReadChallenge.deleteMany({where:{wallet}}); await db.$disconnect(); }
});

test("HTTP portfolio endpoint never trusts wallet headers or a client body wallet", { skip: !url }, async () => {
 const db = new PrismaClient({datasources:{db:{url:url!}}});
 const key = Keypair.generate(), wallet = key.publicKey.toBase58(), other = Keypair.generate().publicKey.toBase58();
 const auth = new WalletReadAuth(db,"https://portfolio.example");
 const catalog = new CatalogService(new MemoryCatalogStore(),{programId:"program",collateralMint:"mint"},"memory");
 let seen = "";
 const server = createServer(createCatalogHandler({service:catalog,cluster:"devnet",auth:null,isOperator:()=>false,refresh:async()=>{},walletRoute:walletRoutes(auth,async owner=>{seen=owner;return {wallet:owner,holdings:[]}})}));
 server.listen(0,"127.0.0.1"); await once(server,"listening"); const address=server.address(); if(!address||typeof address==='string')throw Error(); const origin=`http://127.0.0.1:${address.port}`;
 try {
  assert.equal((await fetch(origin+'/wallet/portfolio')).status,405);
  const body=Buffer.from(JSON.stringify({market:Keypair.generate().publicKey.toBase58(),mode:"older",wallet:other}));
  assert.equal((await fetch(origin+'/wallet/portfolio',{method:"POST",headers:{"x-wallet-public-key":wallet},body})).status,403);
  const c=await auth.issue(wallet,bodyDigest(body));
  const response=await fetch(origin+'/wallet/portfolio',{method:"POST",headers:{"x-wallet-public-key":wallet,"x-wallet-challenge":c.id,"x-wallet-signature":signature(key,c)},body});
  assert.equal(response.status,200); assert.equal(seen,wallet); assert.equal((await response.json()).wallet,wallet);
 } finally { server.close();await once(server,"close");await db.walletReadChallenge.deleteMany({where:{wallet}});await db.$disconnect(); }
});

test("wallet session spans read purposes and refuses mutations, another wallet or audience, and expired or revoked tokens", { skip: !url }, async () => {
  const db = new PrismaClient({ datasources: { db: { url: url! } } });
  const key = Keypair.generate(), wallet = key.publicKey.toBase58(), other = Keypair.generate().publicKey.toBase58();
  const audience = "https://portfolio.example";
  let time = new Date();
  const clock = () => time;
  const auth = new WalletReadAuth(db, audience, clock);
  const portfolio = walletRoutes(auth, async () => null, {
    discover: async () => null, exit: async () => null, positions: async wallet => ({ wallet }),
  });
  const baskets = basketRoutes(new WalletReadAuth(db, audience, clock, "baskets"), {
    list: async (wallet: string) => ({ wallet }),
  } as BasketTrackingService);
  const open = { action: "open_read_session" }, path = "/wallet/portfolio";
  const bytes = (body: unknown) => Buffer.from(JSON.stringify(body));
  try {
    const challenge = await auth.issue(wallet, bodyDigest(bytes(open)));
    const proof = { "x-wallet-public-key": wallet, "x-wallet-challenge": challenge.id, "x-wallet-signature": signature(key, challenge, walletReadSessionMessage(challenge)) };
    assert.equal((await portfolio(path, open, bytes(open), { ...proof, "x-wallet-signature": signature(key, challenge) })).status, 403);
    const session = await portfolio(path, open, bytes(open), proof);
    assert.equal(session.status, 200);
    const { token } = session.body as { token: string };
    assert.equal((await portfolio(path, open, bytes(open), proof)).status, 403);
    const headers = { "x-wallet-public-key": wallet, "x-wallet-read-session": token };
    const positions = { action: "positions" };
    assert.deepEqual(await portfolio(path, positions, bytes(positions), headers), { status: 200, body: { wallet } });
    assert.equal((await portfolio(path, positions, bytes(positions), { ...headers, "x-wallet-public-key": other })).status, 403);
    const list = { action: "list" };
    assert.deepEqual(await baskets("/wallet/baskets", list, bytes(list), headers), { status: 200, body: { wallet } });
    for (const action of ["create", "stop", "prepare_devnet_leg", "reconcile"]) {
      const body = { action };
      assert.equal((await baskets("/wallet/baskets", body, bytes(body), headers)).status, 403);
    }
    assert.equal(await new WalletReadAuth(db, "https://another.example", clock).authorize({ wallet, id: "", signature: "", readToken: token, body: bytes(positions) }), null);
    const close = { action: "close_read_session" };
    assert.equal((await portfolio(path, close, bytes(close), headers)).status, 200);
    assert.equal((await portfolio(path, positions, bytes(positions), headers)).status, 403);
    const expired = await auth.createReadSession(wallet);
    time = new Date(time.getTime() + WALLET_READ_SESSION_MS);
    assert.equal((await portfolio(path, positions, bytes(positions), { ...headers, "x-wallet-read-session": expired.token })).status, 403);
  } finally {
    await db.walletReadChallenge.deleteMany({ where: { wallet } });
    await db.walletReadSession.deleteMany({ where: { wallet } });
    await db.$disconnect();
  }
});
