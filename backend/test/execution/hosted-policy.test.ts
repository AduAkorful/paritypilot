import { reviewQuoteFixture } from "../catalog/quote-fixture.js";
import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import { createManualBasket, type ManualBasket, type ObservedGroup } from "@paritypilot/domain";
import { AutomaticApproval, automaticReview } from "../../src/catalog/auto-approval.js";
import { CatalogService } from "../../src/catalog/service.js";
import { MemoryCatalogStore } from "../../src/catalog/store.js";
import { AUTOMATIC_BASKET_LIMIT_MICRO, AUTOMATIC_WALLET_MARKET_LIMIT_MICRO, HostedPolicy } from "../../src/execution/hosted-policy.js";

// The policy reads the wall clock for freshness, so fixtures are observed now.
const now = Math.floor(Date.now() / 1000);
const wallet = "wallet-1";

function observation(groupAddress: string, overrides: Partial<ObservedGroup> = {}): ObservedGroup {
  const endUnix = overrides.endUnix ?? now + 6 * 3600;
  return {
    programId: "program", groupAddress, authority: "creator", groupId: "4", name: "Derby result",
    startUnix: now - 60, resolved: false, winningLeg: 255, slot: "20", observedAtUnix: now,
    legs: ["Home", "Draw", "Away"].map((label, index) => ({
      address: `${groupAddress}-leg-${index}`, groupAddress, collateralMint: "mint", endUnix, resolved: false, label,
    })),
    ...overrides, endUnix,
  };
}

type Plan = { id: string; wallet: string; groupAddress: string; budgetMicro: string; basket: ManualBasket };

/** Only the two reads the entry limits make. */
function database(plans: Plan[]): PrismaClient {
  return {
    trackedBasketPlan: { findMany: async ({ where }: { where: { wallet: string; groupAddress: string } }) =>
      plans.filter(plan => plan.wallet === where.wallet && plan.groupAddress === where.groupAddress).map(({ id, budgetMicro }) => ({ id, budgetMicro })) },
    manualBasket: { findMany: async ({ where }: { where: { id: { in: string[] } } }) =>
      plans.filter(plan => where.id.in.includes(plan.id)).map(plan => ({ id: plan.id, state: JSON.stringify(plan.basket) })) },
  } as unknown as PrismaClient;
}

function plan(id: string, group: string, budgetMicro: string, change: (basket: ManualBasket) => void = () => {}): Plan {
  const basket = createManualBasket(id, wallet, [`${group}-leg-0`, `${group}-leg-1`, `${group}-leg-2`]);
  change(basket);
  return { id, wallet, groupAddress: group, budgetMicro, basket };
}

async function listed(groups: ObservedGroup[]) {
  const catalog = new CatalogService(new MemoryCatalogStore(), { programId: "program", collateralMint: "mint" }, "memory");
  await catalog.applyRead(groups, now, false, groups.map(reviewQuoteFixture));
  catalog.noteAttempt(now, false, null);
  return catalog;
}

async function automaticallyListed(group: string) {
  const catalog = await listed([observation(group)]);
  assert.deepEqual(await new AutomaticApproval(catalog).run(now), [group]);
  return catalog;
}

async function operatorListed(group: string) {
  const market = observation(group);
  const catalog = await listed([market]);
  await catalog.decide({ groupAddress: group, status: "approved", rulesNote: "read the rules", riskNote: "creator resolves", actor: "operator-key", nowUnix: now,
    reviewEvidence: { ...automaticReview(market), normalResolution: "Official full-time result" } });
  return catalog;
}

test("an automatically listed market can be bought, sold back and is reported with its lower limits", async () => {
  const catalog = await automaticallyListed("GroupAuto");
  const policy = new HostedPolicy(database([]), catalog, null);
  assert.equal(typeof await policy.check("buy", "GroupAuto"), "number");
  assert.equal(typeof await policy.check("reduce", "GroupAuto"), "number");
  const availability = await policy.availability("GroupAuto") as Record<string, unknown> & { buy: { enabled: boolean } };
  assert.equal(availability.buy.enabled, true);
  assert.equal(availability.reviewedBy, "automatic");
  assert.equal(availability.basketLimitMicro, AUTOMATIC_BASKET_LIMIT_MICRO.toString());
  assert.equal(availability.walletMarketLimitMicro, AUTOMATIC_WALLET_MARKET_LIMIT_MICRO.toString());
});

test("a basket on an automatically listed market is refused above its limit", async () => {
  const policy = new HostedPolicy(database([]), await automaticallyListed("GroupAuto"), null);
  await policy.checkEntry(wallet, "GroupAuto", AUTOMATIC_BASKET_LIMIT_MICRO);
  await assert.rejects(policy.checkEntry(wallet, "GroupAuto", AUTOMATIC_BASKET_LIMIT_MICRO + 1n), /limited to \$25\.00/);
});

test("one wallet's baskets on an automatically listed market share a total, and untouched stopped baskets are not counted", async () => {
  const catalog = await automaticallyListed("GroupAuto");
  const open = plan("basket-open", "GroupAuto", "20000000");
  const bought = plan("basket-bought", "GroupAuto", "20000000", basket => { basket.stopped = true; basket.legs[0].status = "reconciled"; basket.legs[0].acquiredMicro = "7000000"; });
  const abandoned = plan("basket-abandoned", "GroupAuto", "25000000", basket => { basket.stopped = true; });
  const elsewhere = plan("basket-elsewhere", "GroupOther", "25000000");

  const policy = new HostedPolicy(database([open, bought, abandoned, elsewhere]), catalog, null);
  await policy.checkEntry(wallet, "GroupAuto", 10_000_000n);
  await assert.rejects(policy.checkEntry(wallet, "GroupAuto", 10_000_001n), /at most \$50\.00/);
  // Preparing a buy for a basket that is already recorded does not count that basket twice.
  await policy.checkEntry(wallet, "GroupAuto", 20_000_000n, "basket-open");
  await policy.checkEntry("another-wallet", "GroupAuto", 25_000_000n);
});

test("an operator-reviewed market keeps the full basket limit and has no wallet total", async () => {
  const many = [1, 2, 3].map(index => plan(`basket-${index}`, "GroupReviewed", "100000000"));
  const policy = new HostedPolicy(database(many), await operatorListed("GroupReviewed"), null);
  assert.deepEqual(await policy.limits("GroupReviewed"), { reviewedBy: "operator", basketMicro: 100_000_000n, walletMarketMicro: null });
  await policy.checkEntry(wallet, "GroupReviewed", 100_000_000n);
  await assert.rejects(policy.checkEntry(wallet, "GroupReviewed", 100_000_001n), /limited to \$100\.00/);
});

test("naming one market limits buying to it without closing sales elsewhere", async () => {
  const policy = new HostedPolicy(database([]), await automaticallyListed("GroupAuto"), "GroupOnly");
  await assert.rejects(policy.check("buy", "GroupAuto"), /limited to one market/);
  assert.equal(typeof await policy.check("reduce", "GroupAuto"), "number");
});

test("a suspended or unlisted market cannot be bought, and a suspended one can still be sold back", async () => {
  const catalog = await automaticallyListed("GroupAuto");
  const policy = new HostedPolicy(database([]), catalog, null);
  await catalog.decide({ groupAddress: "GroupAuto", status: "suspended", rulesNote: "", riskNote: "creator went quiet", actor: "operator-key", nowUnix: now });
  await assert.rejects(policy.check("buy", "GroupAuto"), /approved trading conditions/);
  assert.equal(typeof await policy.check("reduce", "GroupAuto"), "number");

  const unlisted = new HostedPolicy(database([]), await listed([observation("GroupCandidate")]), null);
  await assert.rejects(unlisted.check("buy", "GroupCandidate"), /listed market is required/);
  await assert.rejects(unlisted.checkEntry(wallet, "GroupCandidate", 1_000_000n), /no matching review/);
});

test("winnings on an automatically listed market can be collected once it resolves", async () => {
  const catalog = await automaticallyListed("GroupAuto");
  const policy = new HostedPolicy(database([]), catalog, null);
  await assert.rejects(policy.check("claim", "GroupAuto"), /Claims open as the market resolves/);
  const open = observation("GroupAuto");
  const resolved = { ...open, resolved: true, winningLeg: 1, legs: open.legs.map((leg, index) => ({ ...leg, resolved: true, winningSide: index === 1 ? "yes" as const : "no" as const })) };
  await catalog.applyRead([resolved], now, false);
  assert.equal(typeof await policy.check("claim", "GroupAuto"), "number");
});

test("a late price pass does not switch buying off, and a stopped refresh does", async () => {
  const catalog = await automaticallyListed("GroupAuto");
  const policy = new HostedPolicy(database([]), catalog, null);
  await catalog.applyRead([observation("GroupAuto", { observedAtUnix: now - 30 })], now, false);
  assert.equal(typeof await policy.check("buy", "GroupAuto"), "number");
  await catalog.applyRead([observation("GroupAuto", { observedAtUnix: now - 90 })], now, false);
  await assert.rejects(policy.check("buy", "GroupAuto"), /approved trading conditions/);
  assert.equal(typeof await policy.check("reduce", "GroupAuto"), "number");
});
