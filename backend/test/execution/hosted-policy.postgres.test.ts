import { openDatabase } from "../../src/db.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PrismaClient } from "@prisma/client";
import { groupFingerprint, UNRESOLVED_WINNING_LEG, type ObservedGroup } from "@paritypilot/domain";
import { CatalogService } from "../../src/catalog/service.js";
import { PrismaCatalogStore } from "../../src/catalog/prisma-store.js";
import { HostedPolicy } from "../../src/execution/hosted-policy.js";

const url = process.env.PARITY_TEST_DATABASE_URL;

test("hosted broadcast refuses switched or suspended policy, expired preparations, and changed message identity", { skip: !url }, async () => {
  const db = openDatabase(url!);
  const catalog = new CatalogService(new PrismaCatalogStore(db), { programId: "p", collateralMint: "m" }, "database");
  const group = randomUUID(), id = randomUUID();
  const terms = { wallet: "fixture", market: "leg", messageHash: "message", basketId: "basket" };
  const policy = new HostedPolicy(db, catalog, group);
  await db.catalogGroup.create({ data: {
    groupAddress: group, programId: "p", authority: "a", groupId: "0", name: "test", outcomeLabels: "[]",
    legAddresses: "[]", startUnix: 0, endUnix: 0, source: "controlled_demo", approvalStatus: "approved",
    approvedFingerprint: "fingerprint", decisionVersion: 7, updatedAtUnix: 0,
  } });
  try {
    await policy.record({ id, groupAddress: group, action: "buy", leg: 0, decisionVersion: 7,
      expiresAtMs: Date.now() + 120_000, ...terms });
    const lock = (detail = terms) => db.$transaction(tx => policy.lock(tx, id, "buy", group, detail));
    assert.equal(await db.$transaction(tx => policy.lockAtomic(tx, group, 7, "fingerprint", true)), true);
    assert.equal(await db.$transaction(tx => policy.lockAtomic(tx, group, 7, "fingerprint")), true);
    await db.catalogGroup.update({ where: { groupAddress: group }, data: { decisionVersion: 8 } });
    assert.equal(await db.$transaction(tx => policy.lockAtomic(tx, group, 7, "fingerprint")), false);
    await db.catalogGroup.update({ where: { groupAddress: group }, data: { decisionVersion: 7 } });
    assert.equal(await lock(), true);
    assert.equal(await lock({ ...terms, messageHash: "changed" }), false);
    let suspended = false, suspension: Promise<void> | undefined;
    await db.$transaction(async broadcasting => {
      assert.equal(await policy.lock(broadcasting, id, "buy", group, terms), true);
      // A suspension is a transaction too, so it cannot start until this one has finished.
      suspension = db.$transaction(async operator => {
        await operator.$executeRaw`UPDATE "CatalogGroup" SET "approvalStatus" = 'suspended' WHERE "groupAddress" = ${group}`;
        suspended = true;
      });
      await new Promise(resolve => setTimeout(resolve, 150));
      assert.equal(suspended, false);
    });
    await suspension;
    assert.equal(suspended, true);
    await db.catalogGroup.update({ where: { groupAddress: group }, data: { approvalStatus: "suspended", decisionVersion: 8 } });
    assert.equal(await lock(), false);
    // A suspension stops buys but leaves holders a sale under the suspended decision.
    assert.equal(await db.$transaction(tx => policy.lockAtomic(tx, group, 8, "fingerprint")), false);
    assert.equal(await db.$transaction(tx => policy.lockAtomic(tx, group, 8, "fingerprint", true)), true);
    assert.equal(await db.$transaction(tx => policy.lockAtomic(tx, group, 7, "fingerprint", true)), false, "a stale decision version still fails");
    await db.catalogGroup.update({ where: { groupAddress: group }, data: { approvalStatus: "approved", decisionVersion: 7 } });
    await db.hostedPreparation.update({ where: { id }, data: { expiresAt: new Date(0) } });
    assert.equal(await lock(), false);
  } finally {
    await db.hostedPreparation.deleteMany({ where: { id } });
    await db.catalogGroup.delete({ where: { groupAddress: group } });
    await db.$disconnect();
  }
});

test("rotation keeps settlement for reviewed earlier groups when their legs finalize", { skip: !url }, async () => {
  const db = openDatabase(url!);
  const catalog = new CatalogService(new PrismaCatalogStore(db), { programId: "p", collateralMint: "m" }, "database");
  const group = randomUUID();
  const now = Math.floor(Date.now() / 1000);
  const observation: ObservedGroup = {
    groupAddress: group, programId: "p", authority: "a", groupId: "0", name: "test",
    startUnix: now - 120, endUnix: now - 60, observedAtUnix: now, slot: "1",
    resolved: false, winningLeg: UNRESOLVED_WINNING_LEG,
    legs: [0, 1, 2].map(leg => ({ address: `leg-${leg}`, groupAddress: group, collateralMint: "m",
      endUnix: now - 60, resolved: false, label: `Leg ${leg}` })),
  };
  const fingerprint = groupFingerprint(observation);
  const policy = new HostedPolicy(db, catalog, randomUUID());
  await db.catalogGroup.create({ data: {
    groupAddress: group, programId: observation.programId, authority: observation.authority, groupId: observation.groupId,
    name: observation.name, startUnix: observation.startUnix, endUnix: observation.endUnix, source: "controlled_demo",
    approvalStatus: "approved", approvedFingerprint: fingerprint, decisionVersion: 1, updatedAtUnix: now,
    outcomeLabels: "[]", legAddresses: "[]", observation: JSON.stringify(observation),
  } });
  try {
    await db.approvalEvent.create({ data: {
      id: randomUUID(), groupAddress: group, actor: "operator", atUnix: now - 100, previousStatus: "candidate",
      newStatus: "approved", rulesNote: "fixture", riskNote: "fixture", fingerprint, reviewEvidence: "{}",
    } });
    await assert.rejects(policy.check("buy", group), /limited to one market/);
    await assert.rejects(policy.check("claim", group), /legs finalize/);
    observation.resolved = true;
    observation.winningLeg = 0;
    observation.legs[0]!.resolved = true;
    await db.catalogGroup.update({ where: { groupAddress: group }, data: { observation: JSON.stringify(observation) } });
    assert.equal(await policy.check("claim", group), 1);
    observation.authority = "different";
    await db.catalogGroup.update({ where: { groupAddress: group }, data: { observation: JSON.stringify(observation) } });
    await assert.rejects(policy.check("claim", group), /differs from the reviewed/);
  } finally {
    await db.approvalEvent.deleteMany({ where: { groupAddress: group } });
    await db.catalogGroup.delete({ where: { groupAddress: group } });
    await db.$disconnect();
  }
});

test("suspension blocks buys but keeps recovery sales open, and atomic stays off until a wallet is measured", { skip: !url }, async () => {
  const db = openDatabase(url!);
  const catalog = new CatalogService(new PrismaCatalogStore(db), { programId: "p", collateralMint: "m" }, "database");
  const group = randomUUID();
  const now = Math.floor(Date.now() / 1000);
  const observation: ObservedGroup = {
    groupAddress: group, programId: "p", authority: "a", groupId: "0", name: "test",
    startUnix: now - 120, endUnix: now + 3_600, observedAtUnix: now, slot: "1",
    resolved: false, winningLeg: UNRESOLVED_WINNING_LEG,
    legs: [0, 1, 2].map(leg => ({ address: `leg-${leg}`, groupAddress: group, collateralMint: "m",
      endUnix: now + 3_600, resolved: false, label: `Leg ${leg}` })),
  };
  const fingerprint = groupFingerprint(observation);
  await db.catalogGroup.create({ data: {
    groupAddress: group, programId: observation.programId, authority: observation.authority, groupId: observation.groupId,
    name: observation.name, startUnix: observation.startUnix, endUnix: observation.endUnix, source: "controlled_demo",
    approvalStatus: "suspended", approvedFingerprint: fingerprint, decisionVersion: 3, updatedAtUnix: now,
    // One-transaction baskets are offered on three-outcome markets only, so the stored record carries its outcomes.
    outcomeLabels: JSON.stringify(observation.legs.map(leg => leg.label)), legAddresses: JSON.stringify(observation.legs.map(leg => leg.address)), observation: JSON.stringify(observation),
  } });
  try {
    await db.approvalEvent.create({ data: {
      id: randomUUID(), groupAddress: group, actor: "operator", atUnix: now - 100, previousStatus: "candidate",
      newStatus: "approved", rulesNote: "fixture", riskNote: "fixture", fingerprint, reviewEvidence: "{}",
    } });
    const unmeasured = new HostedPolicy(db, catalog, group);
    await assert.rejects(unmeasured.check("buy", group), /approved trading conditions/);
    assert.equal(await unmeasured.check("reduce", group), 3);
    const availability = await unmeasured.availability(group);
    assert.equal(availability.reduce.enabled, true);
    assert.equal(availability.atomicBuy.enabled, false);
    assert.equal(availability.atomicExit.enabled, false);
    await assert.rejects(unmeasured.checkAtomic(group, true), /not enabled/);
    const measured = new HostedPolicy(db, catalog, group, ["guest"]);
    assert.equal(await measured.checkAtomic(group, true), 3);
    assert.deepEqual((await measured.availability(group)).atomicWallets, ["guest"]);
    observation.endUnix = now - 1;
    await db.catalogGroup.update({ where: { groupAddress: group }, data: { observation: JSON.stringify(observation) } });
    await assert.rejects(unmeasured.check("reduce", group), /stops trading/);
  } finally {
    await db.approvalEvent.deleteMany({ where: { groupAddress: group } });
    await db.catalogGroup.delete({ where: { groupAddress: group } });
    await db.$disconnect();
  }
});
