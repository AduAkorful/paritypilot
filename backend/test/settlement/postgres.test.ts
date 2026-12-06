import test from "node:test";
import assert from "node:assert/strict";
import { createHash, createPrivateKey, randomUUID, sign } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { PrismaClient } from "@prisma/client";
import { Keypair } from "@solana/web3.js";
import { MAX_OUTCOMES, walletSettlementMessage, walletClaimMessage, walletReadMessage, walletBasketMessage, type WalletReceipt } from "@paritypilot/domain";
import { DEVNET_MUSDC_MINT, PREDICT_PROGRAM_ID, openReadClient, readSettlementMonitoringSnapshot } from "@paritypilot/protocol";
import { PortfolioLedger } from "../../src/portfolio/service.js";
import { WalletSettlementService } from "../../src/settlement/service.js";
import { WalletReadAuth } from "../../src/wallet-auth/auth.js";
import { bodyDigest } from "../../src/operator-auth/auth.js";
import { settlementRoutes } from "../../src/settlement/http.js";
import { createCatalogHandler } from "../../src/server.js";
import { CatalogService } from "../../src/catalog/service.js";
import { MemoryCatalogStore } from "../../src/catalog/store.js";
const url = process.env.PARITY_TEST_DATABASE_URL;
const network = { cluster: "devnet", rpcUrl: "http://127.0.0.1:8899", programId: PREDICT_PROGRAM_ID, collateralMint: DEVNET_MUSDC_MINT };
const amount = (amount: bigint, symbol = "OUTCOME") => ({ amount, decimals: 6, symbol });
test("settlement previews use trusted basket lots, all balances and no financial writes", { skip: !url }, async () => {
  const db = new PrismaClient({ datasources: { db: { url: url! } } }), key = Keypair.generate();
  const wallet = key.publicKey.toBase58(), market = Keypair.generate().publicKey.toBase58(), group = Keypair.generate().publicKey.toBase58();
  const yes = Keypair.generate().publicKey.toBase58(), no = Keypair.generate().publicKey.toBase58();
  const basketIds = [randomUUID(), randomUUID()];
  let now = 1005, outage = false;
  const observation: Awaited<ReturnType<typeof readSettlementMonitoringSnapshot>> = {
    wallet, group, market, legIndex: 1, authority: Keypair.generate().publicKey.toBase58(), endUnix: "900", yesMint: yes, noMint: no, commitment: "finalized",
    snapshot: { group: { kind: "normal", winningIndex: 0 }, legIndex: 1, legCount: 3, leg: { resolved: true, winningSide: "no" }, yesBalance: amount(2n, "YES"), noBalance: amount(7n, "NO"), claim: { kind: "none" }, observedAtUnix: 1000, minContextSlot: 30n },
    accounts: { yes: { quantity: amount(2n), nonAssociatedAmount: amount(0n), frozenAccounts: 0 }, no: { quantity: amount(7n), nonAssociatedAmount: amount(0n), frozenAccounts: 0 } }, claimBlockers: [],
  };
  const service = new WalletSettlementService(db, network, { open: openReadClient, read: async () => { if (outage) throw new Error("RPC unavailable"); return observation; } }, () => now);
  const ledger = new PortfolioLedger(db, DEVNET_MUSDC_MINT);
  const base: WalletReceipt = { cluster: "devnet", programId: PREDICT_PROGRAM_ID, collateralMint: DEVNET_MUSDC_MINT, wallet, market, signature: "yes-buy", slot: "20", transactionIndex: 0, finality: "finalized", outcome: "success", walletFeeLamports: "7", balances: [{ account: "cash", mint: DEVNET_MUSDC_MINT, decimals: 6, preMicro: "14", postMicro: "10" }, { account: "yes-account", mint: yes, decimals: 6, preMicro: "0", postMicro: "2" }], trade: { kind: "buy", mint: yes, quantityMicro: "2", collateralMicro: "4" } };
  const receipts: WalletReceipt[] = [base,
    { ...base, signature: "no-buy-a", slot: "21", balances: [{ ...base.balances[0]!, preMicro: "10", postMicro: "8" }, { account: "no-account", mint: no, decimals: 6, preMicro: "0", postMicro: "3" }], trade: { kind: "buy", mint: no, quantityMicro: "3", collateralMicro: "2" } },
    { ...base, signature: "no-buy-b", slot: "22", balances: [{ ...base.balances[0]!, preMicro: "8", postMicro: "5" }, { account: "no-account", mint: no, decimals: 6, preMicro: "3", postMicro: "7" }], trade: { kind: "buy", mint: no, quantityMicro: "4", collateralMicro: "3" } },
  ];
  try {
    for (const id of basketIds) await db.trackedBasketPlan.create({ data: { id, wallet, requestId: randomUUID(), groupAddress: group, fingerprint: "isolated-fixture", budgetMicro: "10000000", legs: JSON.stringify([{ market: Keypair.generate().publicKey.toBase58(), mint: Keypair.generate().publicKey.toBase58() }, { market, mint: no }, { market: Keypair.generate().publicKey.toBase58(), mint: Keypair.generate().publicKey.toBase58() }]) } });
    for (const [i, receipt] of receipts.entries()) {
      await ledger.ingestVerified(receipt);
      if (i === 0) continue; // YES holdings imported externally remain unattributed.
      await db.trackedExecutionAttempt.create({ data: { id: randomUUID(), wallet, basketId: basketIds[i - 1]!, leg: 1, market, mint: receipt.trade!.mint, signature: receipt.signature, messageHash: "fixture", quoteId: "fixture", inputMicro: receipt.trade!.collateralMicro, minimumMicro: receipt.trade!.quantityMicro, state: "reconciled", receiptHash: createHash("sha256").update(JSON.stringify(receipt)).digest("hex") } });
    }
    const before = await ledger.read(wallet, market);
    const result = await service.read(wallet, group, market, 1);
    assert.equal(result.claimEnabled, false); assert.equal(result.status, "claim_candidate");
    if (!result.preview) throw new Error("Preview missing");
    assert.equal(result.preview.status, "available"); assert.equal(result.preview.estimatedCollateral?.amount, 7n);
    assert.deepEqual(result.preview.allocations.map(a => a.basketId), [null, basketIds[0], basketIds[1]]);
    assert.equal(result.preview.allocations[0]?.estimatedProceeds.amount, 0n);
    assert.deepEqual((await ledger.read(wallet, market)).lots, before.lots);
    assert.equal(await db.walletReceipt.count({ where: { wallet } }), 3);
    await service.read(wallet, group, market, 1);
    assert.equal(await db.walletNotification.count({ where: { wallet, kind: "settlement_candidate" } }), 1);
    assert.equal(await db.walletNotification.count({ where: { wallet, kind: "claim_confirmed" } }), 0);
    observation.claimBlockers = ["non_associated_holdings"];
    assert.equal((await service.read(wallet, group, market, 1)).preview?.reason, "unsupported_token_accounts");
    observation.claimBlockers = [];
    await db.manualExecutionReservation.create({ data: { wallet, market, basketId: basketIds[0]!, attemptId: randomUUID() } });
    const reserved = await service.read(wallet, group, market, 1);
    assert.ok(reserved.claimBlockers.includes("execution_reservation")); assert.equal(reserved.preview?.reason, "execution_unresolved");
    await db.manualExecutionReservation.deleteMany({ where: { wallet } });
    observation.snapshot.noBalance = amount(8n, "NO");
    assert.equal((await service.read(wallet, group, market, 1)).preview?.reason, "balances_not_reconciled");
    observation.snapshot.noBalance = amount(7n, "NO"); now = 1016;
    assert.equal((await service.read(wallet, group, market, 1)).status, "stale");
    now = 1005; observation.snapshot.group = { kind: "cancelled" };
    assert.equal((await service.read(wallet, group, market, 1)).lifecycle, "cancelled");
    observation.snapshot.leg = { resolved: false, winningSide: null };
    assert.equal((await service.read(wallet, group, market, 1)).status, "pending_finalization");
    observation.snapshot.group = { kind: "pending" };
    const pending = await service.read(wallet, group, market, 1); assert.equal(pending.status, "pending_resolution"); assert.equal(pending.lifecycle, "resolution_pending");
    observation.snapshot.group = { kind: "cancelled" }; observation.snapshot.leg = { resolved: true, winningSide: "no" };
    observation.snapshot.yesBalance = amount(0n); observation.snapshot.noBalance = amount(0n);
    const zero = await service.read(wallet, group, market, 1);
    assert.equal(zero.status, "no_winning_balance"); assert.equal(zero.claimHistory, "not_verified");
    outage = true;
    const missing = await service.read(wallet, group, market, 1); assert.equal(missing.status, "data_unavailable"); assert.equal(missing.snapshot, null);
    outage = false; observation.wallet = Keypair.generate().publicKey.toBase58();
    assert.equal((await service.read(wallet, group, market, 1)).snapshot, null);
  } finally {
    await db.walletNotification.deleteMany({ where: { wallet } }); await db.manualExecutionReservation.deleteMany({ where: { wallet } }); await db.trackedExecutionAttempt.deleteMany({ where: { wallet } }); await db.trackedBasketPlan.deleteMany({ where: { wallet } }); await db.walletReceipt.deleteMany({ where: { wallet } }); await db.$disconnect();
  }
});
test("settlement HTTP requires exact, one-use read proofs and never accepts claim or caller financial state", { skip: !url }, async () => {
  const db = new PrismaClient({ datasources: { db: { url: url! } } });
  const key = Keypair.generate(), wallet = key.publicKey.toBase58(), other = Keypair.generate().publicKey.toBase58();
  const audience = "https://settlement.example", auth = new WalletReadAuth(db, audience, undefined, "settlement");
  const portfolio = new WalletReadAuth(db, audience), basket = new WalletReadAuth(db, audience, undefined, "baskets");
  const catalog = new CatalogService(new MemoryCatalogStore(), { programId: PREDICT_PROGRAM_ID, collateralMint: DEVNET_MUSDC_MINT }, "memory");
  let readOwner = "", reads = 0;
  const real = new WalletSettlementService(db, network, { open: openReadClient, read: async () => { throw new Error("fixture outage"); } });
  const server = createServer(createCatalogHandler({ service: catalog, cluster: "devnet", auth: null, isOperator: () => false, refresh: async () => {}, walletRoute: settlementRoutes(auth, { read: async (owner, group, market, index) => { readOwner = owner; reads += 1; return real.read(owner, group, market, index); } }) }));
  server.listen(0, "127.0.0.1"); await once(server, "listening"); const address = server.address(); if (!address || typeof address === "string") throw new Error(); const origin = `http://127.0.0.1:${address.port}`;
  const privateKey = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(key.secretKey.subarray(0, 32))]), format: "der", type: "pkcs8" });
  const body = { action: "read", group: Keypair.generate().publicKey.toBase58(), market: Keypair.generate().publicKey.toBase58(), legIndex: 1, wallet: other, claim: { kind: "reconciled" }, collateralReceived: "999999999" };
  async function proof(data: object, purpose: "settlement" | "portfolio" | "baskets" = "settlement") {
    const bytes = Buffer.from(JSON.stringify(data)), verifier = purpose === "settlement" ? auth : purpose === "portfolio" ? portfolio : basket;
    const c = await verifier.issue(wallet, bodyDigest(bytes));
    const message = purpose === "settlement" ? walletSettlementMessage(c) : purpose === "portfolio" ? walletReadMessage(c) : walletBasketMessage(c);
    return { bytes, headers: { "content-type": "application/json", "x-wallet-public-key": wallet, "x-wallet-challenge": c.id, "x-wallet-signature": sign(null, Buffer.from(message), privateKey).toString("base64") } };
  }
  const post = (p: Awaited<ReturnType<typeof proof>>) => fetch(origin + "/wallet/settlement", { method: "POST", headers: p.headers, body: p.bytes });
  try {
    assert.equal((await fetch(origin + "/wallet/settlement")).status, 405);
    assert.equal((await fetch(origin + "/wallet/settlement", { method: "POST", headers: { "x-wallet-public-key": wallet }, body: '{}' })).status, 403);
    assert.equal((await post(await proof(body, "portfolio"))).status, 403); assert.equal((await post(await proof(body, "baskets"))).status, 403);
    const p = await proof(body);
    assert.equal((await post({ ...p, bytes: Buffer.from(JSON.stringify({ ...body, market: other })) })).status, 403);
    const onceOnly = await Promise.all([post(p), post(p)]);
    assert.deepEqual(onceOnly.map(r => r.status).sort(), [200, 403]); assert.equal(readOwner, wallet); assert.equal(reads, 1);
    const r = await post(await proof(body)); const result = await r.json(); assert.equal(result.wallet, wallet); assert.equal(result.status, "data_unavailable"); assert.equal(result.claimEnabled, false);
    assert.equal((await post(await proof({ ...body, action: "claim" }))).status, 409);
    assert.equal((await post(await proof({ ...body, legIndex: MAX_OUTCOMES }))).status, 400);
    const bytes = Buffer.from(JSON.stringify(body)), c = await auth.issue(wallet, bodyDigest(bytes));
    const signed = sign(null, Buffer.from(walletSettlementMessage(c)), privateKey).toString("base64");
    assert.equal(await portfolio.authorize({ wallet, id: c.id, signature: signed, body: bytes }), null);
    assert.equal(await basket.authorize({ wallet, id: c.id, signature: signed, body: bytes }), null);
    const claimAuth = new WalletReadAuth(db, audience, undefined, "claims");
    assert.equal(await claimAuth.authorize({ wallet, id: c.id, signature: signed, body: bytes }), null);
    const claimChallenge = await claimAuth.issue(wallet, bodyDigest(bytes));
    const claimSignature = sign(null, Buffer.from(walletClaimMessage(claimChallenge)), privateKey).toString("base64");
    const claimProof = { wallet, id: claimChallenge.id, signature: claimSignature, body: bytes };
    assert.equal(await auth.authorize(claimProof), null);
    assert.equal(await claimAuth.authorize(claimProof), wallet);
    assert.equal(await claimAuth.authorize(claimProof), null);
    const restarted = new WalletReadAuth(db, audience, undefined, "settlement");
    assert.equal(await restarted.authorize({ wallet, id: c.id, signature: signed, body: bytes }), wallet);
    let now = new Date(); const expiring = new WalletReadAuth(db, audience, () => now, "settlement"), old = await expiring.issue(wallet, bodyDigest(bytes)); now = new Date(now.getTime() + 120000);
    assert.equal(await expiring.authorize({ wallet, id: old.id, signature: sign(null, Buffer.from(walletSettlementMessage(old)), privateKey).toString("base64"), body: bytes }), null);
  } finally { server.close(); await once(server, "close"); await db.walletSettlementChallenge.deleteMany({ where: { wallet } }); await db.walletReadChallenge.deleteMany({ where: { wallet } }); await db.walletBasketChallenge.deleteMany({ where: { wallet } }); await db.walletClaimChallenge.deleteMany({ where: { wallet } }); await db.$disconnect(); }
});
