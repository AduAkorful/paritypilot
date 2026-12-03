import { reviewQuoteFixture } from "./quote-fixture.js";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { Keypair } from "@solana/web3.js";
import { PrismaClient } from "@prisma/client";
import { PrismaCatalogStore } from "../../src/catalog/prisma-store.js";
import { CatalogService } from "../../src/catalog/service.js";
import { routeCatalog } from "../../src/catalog/http.js";
import type { ObservedGroup } from "@paritypilot/domain";
const url = process.env.PARITY_TEST_DATABASE_URL;
test("review evidence survives restart, audits roll back atomically, and refresh preserves approval", { skip: !url && "isolated migrated Postgres required" }, async () => {
  const db = new PrismaClient({ datasources: { db: { url: url! } } });
  const store = new PrismaCatalogStore(db), service = new CatalogService(store, { programId: "program", collateralMint: "mint" }, "postgres");
  const now = Math.floor(Date.now() / 1000), address = Keypair.generate().publicKey.toBase58();
  const group: ObservedGroup = { groupAddress: address, programId: "program", authority: "authority", groupId: "1", name: "INTEGRATION TEST ONLY", startUnix: now - 20, endUnix: now + 3600, resolved: false, winningLeg: 255, slot: "123", observedAtUnix: now, legs: ["a", "b", "c"].map(address => ({ address, groupAddress: "", collateralMint: "mint", endUnix: now + 3600, resolved: false, label: address })) };
  group.legs.forEach(l => l.groupAddress = address);
  const wallet = Keypair.generate().publicKey.toBase58();
  const evidence = { authority: "authority", deadlineUnix: group.endUnix, outcomes: group.legs.map(l => ({ legAddress: l.address, definition: l.label })), normalResolution: "Exactly one wins", settlementEvidence: "Published test results", cancellationRules: "Cancel if abandoned", rulesSource: "https://example.com/integration-fixture" };
  const call = (svc: CatalogService, time = now) => routeCatalog({ method: "GET", path: `/catalog/${address}`, body: {}, operator: null, isOperator: () => false, cluster: "devnet", service: svc, nowUnix: time, refresh: async () => {} });
  try {
    await service.applyRead([group], now, false, [reviewQuoteFixture(group)]);
    const stale = (await service.get(address))!;
    await service.decide({ groupAddress: address, status: "approved", rulesNote: "Test review", reviewEvidence: evidence, riskNote: "Fixture only", actor: "test-operator", nowUnix: now });
    await store.save(stale);
    const restarted = new CatalogService(new PrismaCatalogStore(db), { programId: "program", collateralMint: "mint" }, "postgres");
    assert.equal((await restarted.get(address))?.approvalStatus, "approved");
    const response = await call(restarted);
    assert.equal(response.status, 200);
    assert.deepEqual((response.body as { review: unknown }).review, { ...evidence, expectedSettlement: null, settlementTimingSource: null });
    const record = (await restarted.get(address))!, audit = (await restarted.approvals(address))[0]!;
    await db.trackedBasketPlan.createMany({ data: [0, 1].map(() => ({ id: randomUUID(), wallet, requestId: randomUUID(), groupAddress: address, fingerprint: "fixture", budgetMicro: "1", legs: "[]" })) });
    await assert.rejects(store.saveWithApproval({ ...record, approvalStatus: "suspended" }, audit));
    assert.equal((await restarted.get(address))?.approvalStatus, "approved");
    assert.equal(await db.walletNotification.count({ where: { wallet } }), 0);
    const aged = await call(restarted, now + 16);
    assert.ok((aged.body as { reasons: string[] }).reasons.includes("stale_snapshot"));
    restarted.noteAttempt(now, true, "Test outage");
    assert.ok(((await call(restarted)).body as { reasons: string[] }).reasons.includes("chain_halted"));
    restarted.noteAttempt(now, false, null);
    await restarted.decide({ groupAddress: address, status: "suspended", rulesNote: "", riskNote: "Test", actor: "test-operator", nowUnix: now });
    assert.ok(((await call(restarted)).body as { reasons: string[] }).reasons.includes("suspended"));
    assert.equal(await db.walletNotification.count({ where: { wallet, kind: "market_suspended" } }), 1);
  } finally {
    await db.walletNotification.deleteMany({ where: { wallet } });
    await db.trackedBasketPlan.deleteMany({ where: { wallet } });
    await db.approvalEvent.deleteMany({ where: { groupAddress: address } });
    await db.catalogGroup.deleteMany({ where: { groupAddress: address } }); await db.$disconnect();
  }
});

test("concurrent signed decision versions allow one winner and one audit row", { skip: !url }, async () => {
  const db = new PrismaClient({ datasources: { db: { url: url! } } });
  const address = Keypair.generate().publicKey.toBase58();
  const first = new CatalogService(new PrismaCatalogStore(db), { programId: "program", collateralMint: "mint" }, "postgres");
  const second = new CatalogService(new PrismaCatalogStore(db), { programId: "program", collateralMint: "mint" }, "postgres");
  const now = Math.floor(Date.now() / 1000);
  try {
    await first.register({ groupAddress: address, actor: "fixture", source: "controlled_demo", nowUnix: now });
    const basis = { groupAddress: address, decisionVersion: 1, observedFingerprint: null, rulesNote: "", riskNote: "Fixture", actor: "fixture", nowUnix: now };
    const results = await Promise.allSettled([
      first.decide({ ...basis, status: "candidate" }),
      second.decide({ ...basis, status: "suspended" }),
    ]);
    assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
    const rejected = results.find(result => result.status === "rejected");
    assert.equal(rejected?.status === "rejected" && rejected.reason.status, 409);
    assert.equal((await first.get(address))?.decisionVersion, 2);
    assert.equal((await first.approvals(address)).length, 2);
  } finally {
    await db.approvalEvent.deleteMany({ where: { groupAddress: address } });
    await db.catalogGroup.deleteMany({ where: { groupAddress: address } });
    await db.$disconnect();
  }
});
