import { reviewQuoteFixture } from "./quote-fixture.js";
import assert from "node:assert/strict";
import test from "node:test";
import type { ObservedGroup } from "@paritypilot/domain";
import { routeCatalog } from "../../src/catalog/http.js";
import { CatalogService } from "../../src/catalog/service.js";
import { MemoryCatalogStore } from "../../src/catalog/store.js";

const now = 1_700_000_000;
const end = now + 3600;
const operator = "operator-key";

function observation(): ObservedGroup {
  const groupAddress = "Group111";
  return {
    programId: "program",
    groupAddress,
    authority: "authority",
    groupId: "4",
    name: "Sample",
    startUnix: now - 60,
    endUnix: end,
    resolved: false,
    winningLeg: 255,
    slot: "20",
    observedAtUnix: now,
    legs: [0, 1, 2].map((index) => ({
      address: `leg-${index}`,
      groupAddress,
      collateralMint: "mint",
      endUnix: end,
      resolved: false,
      label: `Leg ${index}`,
    })),
  };
}

function review(group = observation()) {
  return { authority: group.authority, deadlineUnix: group.endUnix, outcomes: group.legs.map(l => ({ legAddress: l.address, definition: l.label })), normalResolution: "Exactly one specified outcome wins", settlementEvidence: "Published event results", cancellationRules: "Authority cancels if event abandoned" };
}
function service() {
  return new CatalogService(new MemoryCatalogStore(), { programId: "program", collateralMint: "mint" }, "memory");
}

async function call(
  catalog: CatalogService,
  method: string,
  path: string,
  body: unknown = {},
  asOperator = true,
  nowUnix = now,
) {
  return routeCatalog({
    method,
    path,
    body,
    operator: asOperator ? operator : null,
    cluster: "devnet",
    service: catalog,
    isOperator: (key) => key === operator,
    nowUnix,
    refresh: async () => {
      await catalog.applyRead([observation()], now, false, [reviewQuoteFixture(observation())]);
      catalog.noteAttempt(now, false, null);
    },
  });
}

test("refresh stores a chain snapshot that approval cannot mark executable", async () => {
  const catalog = service();
  const refreshed = await call(catalog, "POST", "/catalog/refresh");
  assert.equal(refreshed.status, 200);
  const listed = await call(catalog, "GET", "/catalog", {}, false);
  assert.equal(listed.status, 200);
  const body = listed.body as { executableRanking: unknown[]; groups: Array<{ executable: boolean; reasons: string[] }> };
  assert.deepEqual(body.executableRanking, []);
  assert.equal(body.groups.length, 0);

  const denied = await call(catalog, "POST", "/catalog/Group111/decision", { status: "approved", rulesNote: "three outcomes" }, false);
  assert.equal(denied.status, 403);

  const approved = await call(catalog, "POST", "/catalog/Group111/decision", {
    status: "approved",
    decisionVersion: 0, observedFingerprint: (await catalog.get("Group111"))?.latest?.fingerprint,
    reviewEvidence: review(),
    rulesNote: "three mutually exclusive outcomes",
    riskNote: "devnet demo",
  });
  assert.equal(approved.status, 200);
  const approvedBody = approved.body as { executable: boolean; approvalStatus: string; audit: unknown[] };
  assert.equal(approvedBody.approvalStatus, "approved");
  assert.equal(approvedBody.executable, false);
  assert.equal(approvedBody.audit.length, 1);
  const visible = (await call(catalog, "GET", "/catalog", {}, false)).body as typeof body;
  assert.equal(visible.groups.length, 1);
  assert.equal(visible.groups[0]?.executable, false);
  assert.ok(visible.groups[0]?.reasons.includes("quote_unvalidated"));

  const broken = observation();
  broken.legs[0] = { ...broken.legs[0]!, collateralMint: "other" };
  await catalog.applyRead([broken], now, false);
  const after = await catalog.get("Group111");
  assert.equal(after?.latest?.executable, false);
  assert.ok(after?.latest?.reasons.includes("wrong_collateral"));
  assert.equal(after?.approvalStatus, "approved");
});

test("protected ranking sorts by protected surplus and stays non-executable", async () => {
  const catalog = service();
  const second = observation();
  second.groupAddress = "Group222";
  second.legs = second.legs.map((leg) => ({ ...leg, groupAddress: "Group222", address: `${leg.address}-b` }));
  await catalog.applyRead([observation(), second], now, false, [observation(), second].map(reviewQuoteFixture));
  await catalog.decide({ groupAddress: "Group111", status: "approved", reviewEvidence: review(), rulesNote: "Reviewed", riskNote: "Fixture only", actor: operator, nowUnix: now });
  await catalog.decide({ groupAddress: "Group222", status: "approved", reviewEvidence: review(second), rulesNote: "Reviewed", riskNote: "Fixture only", actor: operator, nowUnix: now });
  const stored = (protectedSurplusMicro: string, optimisticSurplusMicro: string, quotedAtUnix: number) => ({
    budgetMicro: "10000000",
    quotedAtUnix,
    eligible: true as const,
    reason: null,
    protectedSurplusMicro,
    optimisticSurplusMicro,
    yesPrices: [0.4, 0.4, 0.4] as [number, number, number],
    yesPriceSum: 1.2,
    drift: 0.2,
    solFeeLamports: "0" as const,
    solFeeNote: "not measured" as const,
    simulated: false as const,
  });
  await catalog.attachQuotes([
    { groupAddress: "Group111", quote: stored("1000", "9000", now) },
    { groupAddress: "Group222", quote: stored("4000", "1000", now) },
  ]);
  const listed = await call(catalog, "GET", "/catalog", {}, false);
  const body = listed.body as {
    executableRanking: unknown[];
    protectedRanking: Array<{ groupAddress: string; executable: boolean; optimisticSurplusMicro: string }>;
  };
  assert.deepEqual(body.executableRanking, []);
  assert.deepEqual(
    body.protectedRanking.map((row) => row.groupAddress),
    ["Group222", "Group111"],
  );
  assert.equal(body.protectedRanking[0]?.executable, false);
  assert.equal(body.protectedRanking[0]?.optimisticSurplusMicro, "1000");

  const customArgs = { method: "GET", path: "/catalog", body: {}, operator: null, cluster: "devnet",
    service: catalog, isOperator: () => false, nowUnix: now, refresh: async () => {}, budgetMicro: 5_000_000n };
  const missing = (await routeCatalog(customArgs)).body as { groups: Array<{ budgetMicro: string | null; yesPrices: number[] | null }>; protectedRanking: unknown[] };
  assert.deepEqual(missing.protectedRanking, []);
  assert.ok(missing.groups.every(row => row.budgetMicro === null && row.yesPrices?.length === 3));
  const custom = (await routeCatalog({
    ...customArgs, quoteAtBudget: (record, budget) => record.groupAddress === "Group111" ?
      { ...stored("2000", "3000", now), budgetMicro: budget.toString() } : null,
  })).body as { protectedRanking: Array<{ groupAddress: string; budgetMicro: string }> };
  assert.deepEqual(custom.protectedRanking.map(row => [row.groupAddress, row.budgetMicro]), [["Group111", "5000000"]]);
});

test("approval is refused before a chain snapshot exists", async () => {
  const catalog = service();
  await call(catalog, "POST", "/catalog/register", { groupAddress: "Group222", source: "controlled_demo" });
  const decision = await call(catalog, "POST", "/catalog/Group222/decision", {
    status: "approved",
    decisionVersion: 1, observedFingerprint: null,
    rulesNote: "labelled demo",
  });
  assert.equal(decision.status, 409);
});

test("a vanished group is recorded missing and stays non-executable", async () => {
  const catalog = service();
  await catalog.applyRead([observation()], now, false, [reviewQuoteFixture(observation())]);
  await catalog.applyRead([], now, false);
  const record = await catalog.get("Group111");
  assert.ok(record?.latest?.reasons.includes("account_missing"));
  assert.equal(record?.latest?.executable, false);
});

test("candidate, suspended and cutoff groups never enter protected ranking", async () => {
  const catalog = service();
  await catalog.applyRead([observation()], now, false, [reviewQuoteFixture(observation())]);
  await catalog.attachQuotes([{ groupAddress: "Group111", quote: { budgetMicro: "10000000", quotedAtUnix: now, eligible: true, liquidityVerified: true, reason: null, protectedSurplusMicro: "100", optimisticSurplusMicro: "500", yesPrices: [0.4, 0.4, 0.4], yesPriceSum: 1.2, drift: 0.2, solFeeLamports: "0", solFeeNote: "not measured", simulated: false } }]);
  let data = (await call(catalog, "GET", "/catalog", {}, false)).body as { groups: unknown[]; protectedRanking: unknown[] };
  assert.equal(data.groups.length, 0);
  await catalog.decide({ groupAddress: "Group111", status: "approved", reviewEvidence: review(), rulesNote: "Reviewed", riskNote: "Fixture only", actor: operator, nowUnix: now });
  data = (await call(catalog, "GET", "/catalog", {}, false)).body as typeof data;
  assert.equal(data.protectedRanking.length, 1);
  // An older quote keeps its place and is labelled by age; it is no longer dropped from the board.
  data = (await call(catalog, "GET", "/catalog", {}, false, now + 16)).body as typeof data;
  assert.equal(data.protectedRanking.length, 1);
  assert.equal((data.groups[0] as { quoteFresh: boolean; quoteState: string }).quoteFresh, false);
  assert.equal((data.groups[0] as { quoteState: string }).quoteState, "stale");
  await catalog.decide({ groupAddress: "Group111", status: "suspended", rulesNote: "", riskNote: "Fixture only", actor: operator, nowUnix: now });
  data = (await call(catalog, "GET", "/catalog", {}, false)).body as typeof data;
  assert.equal(data.protectedRanking.length, 0);
  assert.equal(data.groups.length, 1);
});

test("fresh quotes cannot rank after the cutoff or with future-dated market data", async () => {
  const catalog = service();
  const snapshot = observation();
  const later = end - 900;
  await catalog.applyRead([snapshot], now, false, [reviewQuoteFixture(snapshot)]);
  await catalog.decide({ groupAddress: snapshot.groupAddress, status: "approved", reviewEvidence: review(snapshot), rulesNote: "Reviewed", riskNote: "Fixture only", actor: operator, nowUnix: now });
  snapshot.observedAtUnix = later;
  await catalog.applyRead([snapshot], later, false);
  await catalog.attachQuotes([{ groupAddress: snapshot.groupAddress, quote: { budgetMicro: "10000000", quotedAtUnix: later, eligible: true, reason: null, protectedSurplusMicro: "100", optimisticSurplusMicro: "500", yesPrices: [0.4, 0.4, 0.4], yesPriceSum: 1.2, drift: 0.2, solFeeLamports: "0", solFeeNote: "not measured", simulated: false } }]);
  const cutoff = (await call(catalog, "GET", "/catalog", {}, false, later)).body as { protectedRanking: unknown[]; groups: Array<{ reasons: string[] }> };
  assert.equal(cutoff.protectedRanking.length, 0);
  assert.ok(cutoff.groups[0]?.reasons.includes("regular_cutoff"));
  const future = (await call(catalog, "GET", "/catalog", {}, false, now)).body as typeof cutoff;
  assert.equal(future.protectedRanking.length, 0);
  assert.ok(future.groups[0]?.reasons.includes("stale_snapshot"));
});

test("approval requires structured rules evidence matching chain identity", async () => {
  const catalog = service();
  await catalog.applyRead([observation()], now, false, [reviewQuoteFixture(observation())]);
  const decision = { groupAddress: "Group111", status: "approved" as const, rulesNote: "Reviewed", riskNote: "Fixture only", actor: operator, nowUnix: now };
  await assert.rejects(catalog.decide(decision));
  await assert.rejects(catalog.decide({ ...decision, reviewEvidence: { ...review(), authority: "other" } }));
  // An extra external link in submitted evidence is not stored or published.
  await catalog.decide({ ...decision, reviewEvidence: { ...review(), rulesSource: "https://example.com/rules" } as ReturnType<typeof review> });
  assert.equal(Object.hasOwn((await catalog.approvals("Group111")).at(-1)?.reviewEvidence ?? {}, "rulesSource"), false, "review evidence stores no external rules link");
  await catalog.applyRead([observation()], now, false, [reviewQuoteFixture(observation())]);
  assert.equal((await catalog.get("Group111"))?.approvalStatus, "approved");
});

test("changing source classification invalidates review and returns the group to candidate", async () => {
  const catalog = service();
  await catalog.applyRead([observation()], now, false, [reviewQuoteFixture(observation())]);
  await catalog.decide({ groupAddress: "Group111", status: "approved", reviewEvidence: review(), rulesNote: "Reviewed", riskNote: "Fixture only", actor: operator, nowUnix: now });
  await catalog.register({ groupAddress: "Group111", source: "controlled_demo", actor: operator, nowUnix: now });
  assert.equal((await catalog.get("Group111"))?.approvalStatus, "candidate");
  const data = (await call(catalog, "GET", "/catalog", {}, false)).body as { groups: unknown[] };
  assert.equal(data.groups.length, 0);
});

