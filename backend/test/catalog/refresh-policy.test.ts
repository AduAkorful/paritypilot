import assert from "node:assert/strict";
import test from "node:test";
import type { CatalogRecord } from "../../src/catalog/store.js";
import { approvedRefreshTargets, isQuoteableGroup } from "../../src/catalog/refresh-policy.js";

const now = 2_000_000_000;
function record(overrides: Partial<CatalogRecord> = {}): CatalogRecord {
  return {
    groupAddress: "market",
    programId: "program",
    authority: "authority",
    groupId: "1",
    name: "Fixture",
    outcomeLabels: ["a", "b", "c"],
    legAddresses: ["a", "b", "c"],
    startUnix: now - 60,
    endUnix: now + 60,
    source: "controlled_demo",
    approvalStatus: "approved",
    decisionVersion: 1,
    approvedFingerprint: "fingerprint",
    observation: {
      groupAddress: "market", programId: "program", authority: "authority", groupId: "1", name: "Fixture",
      startUnix: now - 60, endUnix: now + 60, resolved: false, winningLeg: 255, slot: "1", observedAtUnix: now - 1,
      legs: ["a", "b", "c"].map(address => ({ address, groupAddress: "market", collateralMint: "mint", endUnix: now + 60, resolved: false, label: address })),
    },
    latest: null,
    quote: null,
    ...overrides,
  };
}

test("fast refresh includes active approved markets and ended markets awaiting every leg finalization", () => {
  const active = record({ groupAddress: "active" });
  const justClosed = record({ groupAddress: "closed", endUnix: now - 1, observation: { ...record().observation!, endUnix: now - 1, legs: record().observation!.legs.map(leg => ({ ...leg, endUnix: now - 1 })) } });
  const groupResolved = record({ groupAddress: "group-resolved", endUnix: now - 1, observation: { ...record().observation!, resolved: true, winningLeg: 0, endUnix: now - 1, legs: record().observation!.legs.map((leg, index) => ({ ...leg, endUnix: now - 1, resolved: index !== 2 })) } });
  const finalized = record({ groupAddress: "finalized", endUnix: now - 1, observation: { ...record().observation!, resolved: true, winningLeg: 0, endUnix: now - 1, legs: record().observation!.legs.map(leg => ({ ...leg, endUnix: now - 1, resolved: true })) } });
  const candidate = record({ groupAddress: "candidate", approvalStatus: "candidate" });
  const upcoming = record({ groupAddress: "upcoming", observation: { ...record().observation!, startUnix: now + 1 } });

  assert.deepEqual(approvedRefreshTargets([active, justClosed, groupResolved, finalized, candidate, upcoming], now), ["active", "closed", "group-resolved"]);
});

test("only active unresolved groups can produce new-trade quotes", () => {
  const open = record().observation!;
  const closed = { ...open, endUnix: now - 1 };
  const resolved = { ...open, resolved: true, winningLeg: 0 };
  const partiallyFinalized = { ...open, legs: open.legs.map((leg, index) => ({ ...leg, resolved: index < 2 })) };
  assert.equal(isQuoteableGroup(open, now), true);
  assert.equal(isQuoteableGroup(closed, now), false);
  assert.equal(isQuoteableGroup(resolved, now), false);
  assert.equal(isQuoteableGroup(partiallyFinalized, now), false);
});
