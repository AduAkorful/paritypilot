import { reviewQuoteFixture } from "../catalog/quote-fixture.js";
import test from "node:test";
import assert from "node:assert/strict";
import { createPrivateKey, randomUUID, sign } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { PrismaClient } from "@prisma/client";
import { Keypair, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { createRequire } from "node:module";
const { BN, utils } = createRequire(import.meta.url)("@anchor-lang/core") as typeof import("@anchor-lang/core");
import { walletBasketMessage, walletReadMessage, type WalletReceipt, type ObservedGroup } from "@paritypilot/domain";
import { DEVNET_GENESIS_HASH, DEVNET_MUSDC_MINT, PREDICT_PROGRAM_ID, openReadClient, verifyManualBuyCommitment, type NetworkConfig } from "@paritypilot/protocol";
import { CatalogService } from "../../src/catalog/service.js";
import { MemoryCatalogStore } from "../../src/catalog/store.js";
import { PortfolioLedger } from "../../src/portfolio/service.js";
import { BasketTrackingService } from "../../src/execution/tracking.js";
import { HostedPolicy } from "../../src/execution/hosted-policy.js";
import { WalletReadAuth } from "../../src/wallet-auth/auth.js";
import { basketRoutes } from "../../src/execution/http.js";
import { bodyDigest } from "../../src/operator-auth/auth.js";
import { createCatalogHandler } from "../../src/server.js";
const url = process.env.PARITY_TEST_DATABASE_URL;
const network: NetworkConfig = { cluster: "devnet", rpcUrl: "http://127.0.0.1:8899", programId: PREDICT_PROGRAM_ID, collateralMint: DEVNET_MUSDC_MINT, genesisHash: DEVNET_GENESIS_HASH };
async function fixture(withYesRules = false) {
  const now = Math.floor(Date.now() / 1000), groupAddress = Keypair.generate().publicKey.toBase58();
  const group: ObservedGroup = { programId: PREDICT_PROGRAM_ID, groupAddress, authority: Keypair.generate().publicKey.toBase58(), groupId: "1", name: "Isolated synthetic execution test", startUnix: now - 60, endUnix: now + 3600, resolved: false, winningLeg: 255, slot: "10", observedAtUnix: now, legs: [0, 1, 2].map(i => ({ address: Keypair.generate().publicKey.toBase58(), groupAddress, collateralMint: DEVNET_MUSDC_MINT, endUnix: now + 3600, resolved: false, label: `Leg ${i}` })) };
  const catalog = new CatalogService(new MemoryCatalogStore(), { programId: PREDICT_PROGRAM_ID, collateralMint: DEVNET_MUSDC_MINT }, "memory");
  await catalog.applyRead([group], now, false, [reviewQuoteFixture(group)]);
  await catalog.decide({ groupAddress, actor: "fixture", status: "approved", nowUnix: now, rulesNote: "Test-only rules", riskNote: "Never live", reviewEvidence: { authority: group.authority, deadlineUnix: group.endUnix, outcomes: group.legs.map(l => ({ legAddress: l.address, definition: l.label })), normalResolution: "Exactly one test result", ...(withYesRules ? { resolutionModel: "exactly_one_yes_all_no_on_cancellation" } : {}), settlementEvidence: "Fixture only", cancellationRules: "Fixture cancellation", rulesSource: "https://example.com/test-fixture-only" } });
  return { catalog, group };
}
function signed(wallet: Keypair, marketText: string, terms = { direction: "usdcToNo" as "usdcToNo" | "noToUsdc", input: 5, minimum: 8 }) {
  const { client } = openReadClient(network), market = new PublicKey(marketText);
  const tx = new Transaction({ feePayer: wallet.publicKey, recentBlockhash: Keypair.generate().publicKey.toBase58() }).add(new TransactionInstruction({ programId: client.programId, keys: [wallet.publicKey, market, client.collateralMint, client.yesMint(market), client.noMint(market)].map((pubkey, i) => ({ pubkey, isSigner: i === 0, isWritable: i < 2 })), data: client.program.coder.instruction.encode("swap", { direction: { [terms.direction]: {} }, amountIn: new BN(terms.input), minOutput: new BN(terms.minimum) }) }));
  tx.sign(wallet); return { message: tx.serializeMessage(), signature: utils.bytes.bs58.encode(tx.signature!), inputMicro: String(terms.input), minimumMicro: String(terms.minimum) };
}
async function cleanup(db: PrismaClient, wallets: string[]) {
  const where = { wallet: { in: wallets } };
  await db.walletNotification.deleteMany({ where }); await db.manualExecutionReservation.deleteMany({ where }); await db.atomicExecutionAttempt.deleteMany({ where }); await db.trackedExecutionAttempt.deleteMany({ where }); await db.trackedBasketPlan.deleteMany({ where }); await db.manualBasket.deleteMany({ where }); await db.walletReceipt.deleteMany({ where }); await db.walletBasketChallenge.deleteMany({ where }); await db.walletReadChallenge.deleteMany({ where }); await db.$disconnect();
}
test("basket attempts persist, bind exact receipts, reserve once and attribute FIFO lots after restart", { skip: !url }, async () => {
  const db = new PrismaClient({ datasources: { db: { url: url! } } }), { catalog, group } = await fixture();
  const key = Keypair.generate(), wallet = key.publicKey.toBase58(), other = Keypair.generate().publicKey.toBase58();
  const { client } = openReadClient(network), market = group.legs[0]!.address;
  const commitment = signed(key, market), mint = client.noMint(new PublicKey(market)).toBase58();
  let receipt: WalletReceipt | null = null;
  const chain = { open: openReadClient, commitment: verifyManualBuyCommitment, receipt: async () => receipt, balances: async (input: { market: import("@solana/web3.js").PublicKey }) => [{ mint: client.noMint(input.market).toBase58(), slot: "30", accounts: [], quantity: { amount: input.market.toBase58() === market && receipt?.outcome === "success" ? 8n : 0n, decimals: 6, symbol: "OUTCOME" } }] };
  const service = new BasketTrackingService(db, catalog, network, chain);
  try {
    const creation = { requestId: randomUUID(), groupAddress: group.groupAddress, budgetMicro: "10000000", acknowledgeManualRisk: true };
    const [a, duplicate] = await Promise.all([service.create(wallet, creation), service.create(wallet, creation)]);
    assert.equal(a.id, duplicate.id); assert.equal((await service.list(wallet)).baskets.length, 1);
    await assert.rejects(service.create(wallet, { ...creation, budgetMicro: "5000000" }));
    await assert.rejects(service.get(other, a.id), /not found/);
    const attempt = { wallet, basketId: a.id, version: a.version, id: randomUUID(), leg: 0 as const, quoteId: "fixture-quote", ...commitment };
    const recorded = await service.recordSignedAttempt(attempt);
    assert.equal((await service.recordSignedAttempt(attempt)).version, recorded.version);
    await assert.rejects(service.recordSignedAttempt({ ...attempt, inputMicro: "6" }));
    const b = await service.create(wallet, { ...creation, requestId: randomUUID() });
    await assert.rejects(service.recordSignedAttempt({ ...attempt, basketId: b.id, version: 0, id: randomUUID(), ...signed(key, market) }));
    assert.equal(await db.trackedExecutionAttempt.count({ where: { wallet } }), 1);
    const unknown = await service.reconcile(wallet, a.id);
    assert.equal(unknown.position.unresolved, true); assert.equal(unknown.position.exposure.worstEstimatedPayout, null);
    assert.equal(unknown.attempts[0]?.state, "unknown"); assert.equal(unknown.basket.legs[0].status, "unknown");
    assert.equal(await db.manualExecutionReservation.count({ where: { wallet } }), 1);
    const r: WalletReceipt = { cluster: "devnet", programId: PREDICT_PROGRAM_ID, collateralMint: DEVNET_MUSDC_MINT, wallet, market, signature: commitment.signature, slot: "20", transactionIndex: 0, finality: "finalized", outcome: "success", walletFeeLamports: "7", balances: [{ account: "cash", mint: DEVNET_MUSDC_MINT, decimals: 6, preMicro: "10", postMicro: "5" }, { account: "tokens", mint, decimals: 6, preMicro: "0", postMicro: "8" }], trade: { kind: "buy", mint, quantityMicro: "8", collateralMicro: "5" } };
    receipt = { ...r, trade: { ...r.trade!, mint: "wrong" } };
    assert.equal((await service.reconcile(wallet, a.id)).attempts[0]?.state, "mismatch");
    assert.equal(await db.walletReceipt.count({ where: { wallet } }), 0);
    receipt = r;
    const restarted = new BasketTrackingService(db, catalog, network, chain);
    const results = await Promise.allSettled([restarted.reconcile(wallet, a.id), service.reconcile(wallet, a.id)]);
    assert.ok(results.some(r => r.status === "fulfilled"));
    const done = await restarted.get(wallet, a.id);
    assert.equal(done.basket.legs[0].status, "reconciled"); assert.equal(done.status, "partial");
    assert.equal(await db.manualExecutionReservation.count({ where: { wallet } }), 0);
    // A reconciled signature cannot be reassigned even after its reservation releases.
    await assert.rejects(restarted.recordSignedAttempt({ ...attempt, basketId: b.id, version: 0, id: randomUUID() }));
    assert.equal((await restarted.get(wallet, b.id)).version, 0);
    assert.equal(await db.manualExecutionReservation.count({ where: { wallet } }), 0);
    assert.equal(await db.trackedExecutionAttempt.count({ where: { wallet } }), 1);
    const projected = await new PortfolioLedger(db, DEVNET_MUSDC_MINT).read(wallet, market);
    assert.equal(projected.lots[0]?.basketId, a.id); assert.equal(projected.lots[0]?.remainingCost?.amount, 5n);
    const view = await restarted.inspect(wallet, a.id);
    assert.equal(view.position.holdings[0]?.noTokens?.amount, 8n); assert.equal(view.position.exposure.worstEstimatedPayout?.amount, 0n);
    await restarted.reconcile(wallet, a.id);
    assert.equal(await db.walletReceipt.count({ where: { wallet } }), 1);
    const notices = await db.walletNotification.findMany({ where: { wallet } });
    assert.equal(notices.filter(n => n.kind === "trade_confirmed").length, 1);
    assert.equal(notices.filter(n => n.kind === "basket_incomplete").length, 1);
    assert.equal(notices.filter(n => n.kind === "execution_unknown").length, 2); // unknown, then mismatched evidence
    await assert.rejects(restarted.stop(wallet, a.id, 0));
    const stopped = await restarted.stop(wallet, a.id, done.version); assert.equal(stopped.basket.stopped, true);
    // No approval gate bypass through a new unreviewed group.
    await catalog.decide({ groupAddress: group.groupAddress, actor: "fixture", status: "suspended", nowUnix: Math.floor(Date.now()/1000), rulesNote: "", riskNote: "" });
    await assert.rejects(service.create(wallet, { ...creation, requestId: randomUUID() }));
  } finally { await cleanup(db, [wallet, other]); }
});

test("one atomic signature reconciles three FIFO effects and releases every market reservation", { skip: !url }, async () => {
  const db = new PrismaClient({ datasources: { db: { url: url! } } }), { catalog, group } = await fixture();
  const key = Keypair.generate(), wallet = key.publicKey.toBase58(), markets = group.legs.map(leg => leg.address) as [string, string, string];
  const { client } = openReadClient(network), signature = `atomic-${randomUUID()}`;
  const inputs = ["10", "11", "12"], quantities = ["20", "21", "22"];
  const receipts = markets.map((market, leg) => ({ cluster: "devnet" as const, programId: PREDICT_PROGRAM_ID, collateralMint: DEVNET_MUSDC_MINT, wallet, market, signature, slot: "50", transactionIndex: 2, finality: "finalized" as const, outcome: "success" as const, walletFeeLamports: leg === 0 ? "5000" : "0", balances: [
    { account: "shared-collateral", mint: DEVNET_MUSDC_MINT, decimals: 6, preMicro: ["100", "90", "79"][leg]!, postMicro: ["90", "79", "67"][leg]! },
    { account: `no-${leg}`, mint: client.noMint(new PublicKey(market)).toBase58(), decimals: 6, preMicro: "0", postMicro: quantities[leg]! },
  ], trade: { kind: "buy" as const, mint: client.noMint(new PublicKey(market)).toBase58(), quantityMicro: quantities[leg]!, collateralMicro: inputs[leg]! } })) as [WalletReceipt, WalletReceipt, WalletReceipt];
  const chain = { open: openReadClient, commitment: verifyManualBuyCommitment, atomicReceipts: async () => receipts, receipt: async () => null,
    balances: async ({ market }: { market: PublicKey }) => [{ mint: client.noMint(market).toBase58(), slot: "60", accounts: [], quantity: { amount: 20n + BigInt(markets.indexOf(market.toBase58())), decimals: 6, symbol: "OUTCOME" } }] };
  const service = new BasketTrackingService(db, catalog, network, chain);
  const hosted = new HostedPolicy(db, catalog, group.groupAddress);
  try {
    const reviewed = await catalog.get(group.groupAddress);
    await db.catalogGroup.create({ data: { groupAddress: group.groupAddress, programId: group.programId, authority: group.authority, groupId: group.groupId, name: group.name, outcomeLabels: JSON.stringify(group.legs.map(leg => leg.label)), legAddresses: JSON.stringify(markets), startUnix: group.startUnix, endUnix: group.endUnix, source: "controlled_demo", approvalStatus: "approved", approvedFingerprint: reviewed?.approvedFingerprint ?? null, decisionVersion: reviewed?.decisionVersion ?? 0, observation: null, latest: null, quote: null, updatedAtUnix: group.observedAtUnix } });
    const created = await service.create(wallet, { requestId: randomUUID(), groupAddress: group.groupAddress, budgetMicro: "10000000", acknowledgeManualRisk: true });
    const attemptId = randomUUID();
    const atomicInput: Parameters<BasketTrackingService["recordAtomicAttempt"]>[0] = { wallet, basketId: created.id, version: created.version, decisionVersion: reviewed!.decisionVersion, id: attemptId, signature, messageHash: "a".repeat(64), quoteId: "b".repeat(64), effects: [0, 1, 2].map(leg => ({ leg: leg as 0 | 1 | 2, inputMicro: inputs[leg]!, minimumMicro: "18" })) as [{ leg: 0; inputMicro: string; minimumMicro: string }, { leg: 1; inputMicro: string; minimumMicro: string }, { leg: 2; inputMicro: string; minimumMicro: string }], validity: { blockhash: "blockhash", blockhashContextSlot: 1, lastValidBlockHeight: 100, expiresAt: new Date(Date.now() + 60_000) } };
    await service.recordAtomicAttempt(atomicInput);
    assert.equal(await db.manualExecutionReservation.count({ where: { wallet } }), 3);
    assert.equal(await service.beginAtomicBroadcast(attemptId, hosted), true);
    await service.noteAtomicSubmitted(attemptId);
    assert.equal((await service.recordAtomicAttempt(atomicInput)).state, "existing");
    assert.equal(await service.beginAtomicBroadcast(attemptId, hosted), false);

    const result = await new BasketTrackingService(db, catalog, network, chain).reconcile(wallet, created.id);
    assert.equal(result.status, "complete");
    assert.deepEqual(result.basket.legs.map(leg => leg.acquiredMicro), quantities);
    assert.equal(result.attempts.filter(row => row.signature === signature).length, 3);
    assert.equal(await db.atomicExecutionAttempt.findUniqueOrThrow({ where: { id: attemptId } }).then(row => row.state), "reconciled");
    assert.equal(await db.manualExecutionReservation.count({ where: { wallet } }), 0);
    const projection = await new PortfolioLedger(db, DEVNET_MUSDC_MINT).read(wallet, markets[1]!);
    assert.equal(projection.lots[0]?.basketId, created.id); assert.equal(projection.lots[0]?.remainingCost?.amount, 11n);
    assert.equal(projection.walletFeeLamports, 0n); // the transaction fee is stored once on the first market receipt.
  } finally { await db.catalogGroup.deleteMany({ where: { groupAddress: group.groupAddress } }); await cleanup(db, [wallet]); }
});
test("finalized failure releases the reservation and conflicting evidence rolls back reconciliation", { skip: !url }, async () => {
  const db = new PrismaClient({ datasources: { db: { url: url! } } }), { catalog, group } = await fixture();
  const key = Keypair.generate(), wallet = key.publicKey.toBase58(), market = group.legs[0]!.address, commitment = signed(key, market);
  const failed: WalletReceipt = { cluster: "devnet", programId: PREDICT_PROGRAM_ID, collateralMint: DEVNET_MUSDC_MINT, wallet, market, signature: commitment.signature, slot: "20", transactionIndex: 0, finality: "finalized", outcome: "failed", walletFeeLamports: "7", balances: [], trade: null };
  const chain = { open: openReadClient, commitment: verifyManualBuyCommitment, receipt: async () => failed, balances: async () => [] };
  const service = new BasketTrackingService(db, catalog, network, chain);
  try {
    const a = await service.create(wallet, { requestId: randomUUID(), groupAddress: group.groupAddress, budgetMicro: "10000000", acknowledgeManualRisk: true });
    await service.recordSignedAttempt({ wallet, basketId: a.id, version: 0, id: randomUUID(), leg: 0, quoteId: "q", ...commitment });
    const ledger = new PortfolioLedger(db, DEVNET_MUSDC_MINT);
    await ledger.ingestVerified({ ...failed, walletFeeLamports: "9" });
    await assert.rejects(service.reconcile(wallet, a.id), /Conflicting/);
    assert.equal((await service.get(wallet, a.id)).attempts[0]?.state, "recorded");
    assert.equal(await db.walletNotification.count({ where: { wallet } }), 0);
    await db.walletReceipt.deleteMany({ where: { wallet } });
    const result = await service.reconcile(wallet, a.id);
    assert.equal(result.attempts[0]?.state, "failed"); assert.equal(result.basket.legs[0].status, "ready");
    assert.equal(await db.manualExecutionReservation.count({ where: { wallet } }), 0);
    assert.equal((await ledger.read(wallet, market)).walletFeeLamports, 7n);
    assert.equal(await db.walletNotification.count({ where: { wallet, kind: "execution_failed" } }), 1);

    // A pre-upgrade basket held its failed reservation after writing the verified receipt.
    const attempt = result.attempts[0]!;
    const legacy = { ...result.basket, stopped: true };
    legacy.legs[0] = { ...legacy.legs[0], status: "failed", signature: attempt.signature, attemptId: attempt.id };
    await db.manualBasket.update({ where: { id: a.id }, data: { state: JSON.stringify(legacy) } });
    await db.manualExecutionReservation.create({ data: { wallet, market, basketId: a.id, attemptId: attempt.id } });
    const checked = await new BasketTrackingService(db, catalog, network, chain).reconcile(wallet, a.id);
    assert.equal(checked.basket.stopped, true);
    assert.equal(await db.manualExecutionReservation.count({ where: { wallet } }), 0);
    assert.equal((await ledger.read(wallet, market)).walletFeeLamports, 7n);
  } finally { await cleanup(db, [wallet]); }
});
test("signed HTTP tracking rejects cross-purpose replay, owner spoofing and public preparation", { skip: !url }, async () => {
  const db = new PrismaClient({ datasources: { db: { url: url! } } }), { catalog } = await fixture();
  const key = Keypair.generate(), wallet = key.publicKey.toBase58(), other = Keypair.generate().publicKey.toBase58();
  const basketAuth = new WalletReadAuth(db, "https://tracking.example", undefined, "baskets"), readAuth = new WalletReadAuth(db, "https://tracking.example");
  const service = new BasketTrackingService(db, catalog, network);
  const server = createServer(createCatalogHandler({ service: catalog, cluster: "devnet", auth: null, isOperator: () => false, refresh: async () => {}, walletRoute: basketRoutes(basketAuth, service) }));
  server.listen(0, "127.0.0.1"); await once(server, "listening"); const address = server.address(); if (!address || typeof address === "string") throw Error(); const origin = `http://127.0.0.1:${address.port}`;
  const privateKey = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(key.secretKey.subarray(0, 32))]), format: "der", type: "pkcs8" });
  async function request(body: object, mode: "basket" | "read" = "basket") {
    const bytes = Buffer.from(JSON.stringify(body)), c = await (mode === "basket" ? basketAuth : readAuth).issue(wallet, bodyDigest(bytes));
    const signature = sign(null, Buffer.from(mode === "basket" ? walletBasketMessage(c) : walletReadMessage(c)), privateKey).toString("base64");
    return fetch(origin + "/wallet/baskets", { method: "POST", headers: { "content-type": "application/json", "x-wallet-public-key": wallet, "x-wallet-challenge": c.id, "x-wallet-signature": signature }, body: bytes });
  }
  try {
    assert.equal((await fetch(origin + "/wallet/baskets")).status, 405);
    assert.equal((await fetch(origin + "/wallet/baskets", { method: "POST", headers: { "x-wallet-public-key": wallet }, body: '{}' })).status, 403);
    assert.equal((await request({ action: "list" }, "read")).status, 403);
    const r = await request({ action: "list", wallet: other }); assert.equal(r.status, 200); assert.equal((await r.json()).wallet, wallet);
    const raw = Buffer.from('{"action":"list"}'), challenge = await basketAuth.issue(wallet, bodyDigest(raw));
    const sig = sign(null, Buffer.from(walletBasketMessage(challenge)), privateKey).toString("base64");
    assert.equal(await readAuth.authorize({ wallet, id: challenge.id, signature: sig, body: raw }), null);
    const proof = { wallet, id: challenge.id, signature: sig, body: raw };
    const onceOnly = await Promise.all([basketAuth.authorize(proof), new WalletReadAuth(db, "https://tracking.example", undefined, "baskets").authorize(proof)]);
    assert.equal(onceOnly.filter(x => x === wallet).length, 1);
    assert.equal((await request({ action: "prepare", id: randomUUID(), signature: "fabricated" })).status, 409);
    assert.equal((await request({ action: "inspect", id: randomUUID() })).status, 404);
  } finally { server.close(); await once(server, "close"); await cleanup(db, [wallet, other]); }
});


test("inspection refuses balances when basket state changes during the chain read", { skip: !url }, async () => {
 const db = new PrismaClient({ datasources: { db: { url: url! } } }), { catalog, group } = await fixture();
 const wallet = Keypair.generate().publicKey.toBase58(); let release!: () => void, started!: () => void;
 const gate = new Promise<void>(resolve => { release = resolve; }), reading = new Promise<void>(resolve => { started = resolve; });
 const chain = { open: openReadClient, commitment: verifyManualBuyCommitment, receipt: async () => null, balances: async () => { started(); await gate; return []; } };
 const service = new BasketTrackingService(db, catalog, network, chain);
 try {
  const basket = await service.create(wallet, { requestId: randomUUID(), groupAddress: group.groupAddress, budgetMicro: "10000000", acknowledgeManualRisk: true });
  const inspection = service.inspect(wallet, basket.id); await reading; await service.stop(wallet, basket.id, basket.version); release();
  await assert.rejects(inspection, /Basket changed during balance observation/);
 } finally { release(); await cleanup(db, [wallet]); }
});

test("a pre-broadcast crash releases only the original reservation and preserves replacement history", { skip: !url }, async () => {
  const db = new PrismaClient({ datasources: { db: { url: url! } } });
  const { catalog, group } = await fixture();
  const key = Keypair.generate(), wallet = key.publicKey.toBase58(), market = group.legs[0]!.address;
  const chain = { open: openReadClient, commitment: verifyManualBuyCommitment, receipt: async () => null, balances: async () => [] };
  const service = new BasketTrackingService(db, catalog, network, chain);
  try {
    const basket = await service.create(wallet, {
      requestId: randomUUID(), groupAddress: group.groupAddress, budgetMicro: "10000000", acknowledgeManualRisk: true,
    });
    const original = randomUUID();
    const validity = { blockhash: Keypair.generate().publicKey.toBase58(), blockhashContextSlot: 10, lastValidBlockHeight: 160 };
    await service.recordSignedAttempt({
      wallet, basketId: basket.id, version: basket.version, id: original, leg: 0, quoteId: "original", ...signed(key, market), validity,
    });
    const restarted = new BasketTrackingService(db, catalog, network, chain);
    const released = await restarted.reconcile(wallet, basket.id);
    assert.equal(released.basket.legs[0].status, "ready");
    assert.equal(released.attempts[0]?.state, "expired_unsent");
    assert.equal(await restarted.beginBroadcast(original), false);
    const replacement = randomUUID();
    await restarted.recordSignedAttempt({
      wallet, basketId: basket.id, version: released.version, id: replacement, leg: 0, quoteId: "replacement", ...signed(key, market), validity,
    });
    assert.equal(await restarted.beginBroadcast(replacement), true);
    assert.equal(await restarted.beginBroadcast(replacement), false);
    assert.equal((await restarted.get(wallet, basket.id)).attempts.length, 2);
    assert.equal((await db.manualExecutionReservation.findUnique({ where: { wallet_market: { wallet, market } } }))?.attemptId, replacement);
  } finally {
    await cleanup(db, [wallet]);
  }
});

test("a reduction journals beside its reconciled purchase and closes the basket after finalization", { skip: !url }, async () => {
  const db = new PrismaClient({ datasources: { db: { url: url! } } });
  const { catalog, group } = await fixture();
  const key = Keypair.generate();
  const wallet = key.publicKey.toBase58();
  const market = group.legs[0]!.address;
  const { client } = openReadClient(network);
  const mint = client.noMint(new PublicKey(market)).toBase58();
  const purchase = signed(key, market);
  let receipt: WalletReceipt = {
    cluster: "devnet", programId: PREDICT_PROGRAM_ID, collateralMint: DEVNET_MUSDC_MINT, wallet, market,
    signature: purchase.signature, slot: "20", transactionIndex: 0, finality: "finalized",
    outcome: "success", walletFeeLamports: "7",
    balances: [
      { account: "cash", mint: DEVNET_MUSDC_MINT, decimals: 6, preMicro: "10", postMicro: "5" },
      { account: "outcome", mint, decimals: 6, preMicro: "0", postMicro: "8" },
    ],
    trade: { kind: "buy", mint, quantityMicro: "8", collateralMicro: "5" },
  };
  const service = new BasketTrackingService(db, catalog, network, {
    open: openReadClient, commitment: verifyManualBuyCommitment, receipt: async () => receipt,
    balances: async () => [],
  });
  try {
    const basket = await service.create(wallet, { requestId: randomUUID(), groupAddress: group.groupAddress,
      budgetMicro: "10000000", acknowledgeManualRisk: true });
    await service.recordSignedAttempt({ wallet, basketId: basket.id, version: basket.version, id: randomUUID(), leg: 0,
      quoteId: "purchase", ...purchase });
    await service.reconcile(wallet, basket.id);
    const partial = await service.get(wallet, basket.id);
    const sale = signed(key, market, { direction: "noToUsdc", input: 8, minimum: 3 });
    const id = randomUUID();
    await service.recordSignedReduction({ wallet, basketId: basket.id, version: partial.version, id, leg: 0,
      quoteId: "reduction", ...sale, validity: { blockhash: key.publicKey.toBase58(), blockhashContextSlot: 20, lastValidBlockHeight: 40 } });
    assert.equal(await db.trackedExecutionAttempt.count({ where: { basketId: basket.id, leg: 0 } }), 2);
    assert.equal(await db.manualExecutionReservation.count({ where: { wallet } }), 1);
    assert.equal(await service.beginBroadcast(id), true);
    assert.equal(await service.beginBroadcast(id), false);
    receipt = { ...receipt, signature: sale.signature, slot: "21",
      balances: [{ ...receipt.balances[0]!, preMicro: "5", postMicro: "8" },
        { ...receipt.balances[1]!, preMicro: "8", postMicro: "0" }],
      trade: { kind: "sell", mint, quantityMicro: "8", collateralMicro: "3" } };
    await service.reconcile(wallet, basket.id);
    const closed = await service.get(wallet, basket.id);
    assert.equal(closed.basket.stopped, true);
    assert.deepEqual(closed.attempts.map(attempt => [attempt.kind, attempt.state]).sort(), [["buy", "reconciled"], ["reduce", "reconciled"]]);
    assert.equal(await db.manualExecutionReservation.count({ where: { wallet } }), 0);
  } finally { await cleanup(db, [wallet]); }
});

test("YES creation requires the current reviewed cancellation acknowledgement and fixes the strategy", { skip: !url }, async () => {
  const db = new PrismaClient({ datasources: { db: { url: url! } } });
  const { catalog, group } = await fixture(true);
  const wallet = Keypair.generate().publicKey.toBase58();
  const service = new BasketTrackingService(db, catalog, network);
  const request = { requestId: randomUUID(), groupAddress: group.groupAddress, budgetMicro: "5000000",
    acknowledgeManualRisk: true, strategy: "yes" as const };
  try {
    const reviewVersion = (await catalog.get(group.groupAddress))!.decisionVersion;
    await assert.rejects(service.create(wallet, request), /cancellation risk/);
    await assert.rejects(service.create(wallet, { ...request, yesRiskReviewVersion: reviewVersion - 1 }), /cancellation risk/);
    const basket = await service.create(wallet, { ...request, yesRiskReviewVersion: reviewVersion });
    assert.equal(basket.strategy, "yes");
    const persisted = await db.trackedBasketPlan.findUniqueOrThrow({ where: { id: basket.id } });
    const { client } = openReadClient(network);
    assert.deepEqual(JSON.parse(persisted.legs).map((leg: { mint: string }) => leg.mint),
      group.legs.map(leg => client.yesMint(new PublicKey(leg.address)).toBase58()));
    await assert.rejects(service.create(wallet, { ...request, strategy: "no" }), /different plan/);
  } finally {
    await cleanup(db, [wallet]);
  }
});
