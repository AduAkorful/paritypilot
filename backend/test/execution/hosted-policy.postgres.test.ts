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
  const db = new PrismaClient({ datasources: { db: { url: url! } } });
  const catalog = new CatalogService(new PrismaCatalogStore(db), { programId: "p", collateralMint: "m" }, "postgres");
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
    await db.$transaction(async broadcasting => {
      assert.equal(await policy.lock(broadcasting, id, "buy", group, terms), true);
      await assert.rejects(db.$transaction(async operator => {
        await operator.$executeRaw`SET LOCAL lock_timeout = '250ms'`;
        await operator.$executeRaw`UPDATE "CatalogGroup" SET "approvalStatus" = 'suspended' WHERE "groupAddress" = ${group}`;
      }), (error: unknown) => !!error && typeof error === "object" && "meta" in error &&
        (error.meta as { code?: string } | undefined)?.code === "55P03");
    });
    await db.catalogGroup.update({ where: { groupAddress: group }, data: { approvalStatus: "suspended", decisionVersion: 8 } });
    assert.equal(await lock(), false);
    assert.equal(await db.$transaction(tx => policy.lockAtomic(tx, group, 8, "fingerprint", true)), false);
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
  const db = new PrismaClient({ datasources: { db: { url: url! } } });
  const catalog = new CatalogService(new PrismaCatalogStore(db), { programId: "p", collateralMint: "m" }, "postgres");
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
    await assert.rejects(policy.check("buy", group), /current controlled market/);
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
