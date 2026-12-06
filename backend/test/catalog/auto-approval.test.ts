import { reviewQuoteFixture } from "./quote-fixture.js";
import assert from "node:assert/strict";
import test from "node:test";
import { groupFingerprint, type ObservedGroup } from "@paritypilot/domain";
import { AUTOMATIC_REVIEW_ACTOR, AutomaticApproval, automaticReview } from "../../src/catalog/auto-approval.js";
import { routeCatalog } from "../../src/catalog/http.js";
import { validateReview } from "../../src/catalog/review.js";
import { CatalogService } from "../../src/catalog/service.js";
import { MemoryCatalogStore } from "../../src/catalog/store.js";

const now = 1_700_000_000;
const operator = "operator-key";

function observation(groupAddress = "Group111", overrides: Partial<ObservedGroup> = {}, labels = ["Home", "Draw", "Away"]): ObservedGroup {
  const endUnix = overrides.endUnix ?? now + 6 * 3600;
  return {
    programId: "program",
    groupAddress,
    authority: "creator",
    groupId: "4",
    name: "Derby result",
    startUnix: now - 60,
    resolved: false,
    winningLeg: 255,
    slot: "20",
    observedAtUnix: now,
    legs: labels.map((label, index) => ({
      address: `${groupAddress}-leg-${index}`,
      groupAddress,
      collateralMint: "mint",
      endUnix,
      resolved: false,
      label,
    })),
    ...overrides,
    endUnix,
  };
}

function service() {
  return new CatalogService(new MemoryCatalogStore(), { programId: "program", collateralMint: "mint" }, "memory");
}

async function observe(catalog: CatalogService, groups: ObservedGroup[], quoted = true) {
  await catalog.applyRead(groups, now, false, quoted ? groups.map(reviewQuoteFixture) : undefined);
  catalog.noteAttempt(now, false, null);
}

async function publicRows(catalog: CatalogService) {
  const response = await routeCatalog({
    method: "GET", path: "/catalog", body: {}, operator: null, cluster: "devnet", service: catalog,
    isOperator: key => key === operator, nowUnix: now, refresh: async () => {},
  });
  assert.equal(response.status, 200);
  return (response.body as { groups: Array<{ groupAddress: string; reviewedBy?: string; approvalStatus: string }> }).groups;
}

function operatorDecision(group: ObservedGroup, status: "approved" | "suspended" | "candidate") {
  return {
    groupAddress: group.groupAddress, status, rulesNote: "read the rules", riskNote: "creator resolves", actor: operator, nowUnix: now,
    reviewEvidence: status === "approved" ? { ...automaticReview(group), normalResolution: "Official full-time result" } : undefined,
  };
}

test("test_run_validThirdPartyMarket_isListedAsAutomatic", async () => {
  const catalog = service();
  const group = observation();
  await observe(catalog, [group]);

  assert.deepEqual(await new AutomaticApproval(catalog).run(now), [group.groupAddress]);

  const record = await catalog.get(group.groupAddress);
  assert.equal(record?.approvalStatus, "approved");
  assert.equal(record?.approvedFingerprint, groupFingerprint(group));
  const [event] = await catalog.approvals(group.groupAddress);
  assert.equal(event?.actor, AUTOMATIC_REVIEW_ACTOR);
  assert.equal(event?.reviewEvidence?.resolutionModel, "exactly_one_yes_all_no_on_cancellation");
  assert.deepEqual(await publicRows(catalog), [{ ...(await publicRows(catalog))[0]!, groupAddress: group.groupAddress, reviewedBy: "automatic", approvalStatus: "approved" }]);
  // A second pass has nothing left to do.
  assert.deepEqual(await new AutomaticApproval(catalog).run(now), []);
});

test("test_automaticReview_anyValidGroup_passesTheOperatorReviewValidation", () => {
  const group = observation();
  assert.doesNotThrow(() => validateReview(automaticReview(group), group));
});

test("test_run_operatorApproval_isReportedAsOperator", async () => {
  const catalog = service();
  const group = observation();
  await observe(catalog, [group]);
  await catalog.decide(operatorDecision(group, "approved"));

  assert.deepEqual(await new AutomaticApproval(catalog).run(now), []);
  assert.equal((await publicRows(catalog))[0]?.reviewedBy, "operator");
});

test("test_run_operatorRejectedMarket_isNeverListedAgain", async () => {
  const catalog = service();
  const group = observation();
  await observe(catalog, [group]);
  await new AutomaticApproval(catalog).run(now);
  await catalog.decide(operatorDecision(group, "candidate"));

  assert.deepEqual(await new AutomaticApproval(catalog).run(now), []);
  assert.equal((await catalog.get(group.groupAddress))?.approvalStatus, "candidate");
  assert.deepEqual(await publicRows(catalog), []);
});

test("test_run_operatorSuspendedMarket_staysSuspended", async () => {
  const catalog = service();
  const group = observation();
  await observe(catalog, [group]);
  await new AutomaticApproval(catalog).run(now);
  await catalog.decide(operatorDecision(group, "suspended"));

  assert.deepEqual(await new AutomaticApproval(catalog).run(now), []);
  assert.equal((await catalog.get(group.groupAddress))?.approvalStatus, "suspended");
});

test("test_run_controlledMarket_isLeftToTheOperator", async () => {
  const catalog = service();
  const group = observation();
  await catalog.register({ groupAddress: group.groupAddress, source: "controlled_demo", actor: operator, nowUnix: now });
  await observe(catalog, [group]);

  assert.deepEqual(await new AutomaticApproval(catalog).run(now), []);
});

test("test_run_marketWithoutAFreshQuote_isSkippedWithoutThrowing", async () => {
  const catalog = service();
  await observe(catalog, [observation()], false);

  assert.deepEqual(await new AutomaticApproval(catalog).run(now), []);
});

test("test_run_marketClosingWithinTheHour_isSkipped", async () => {
  const catalog = service();
  // 15 minutes of cutoff plus 59 minutes of trading left.
  await observe(catalog, [observation("Group111", { endUnix: now + 74 * 60 })]);

  assert.deepEqual(await new AutomaticApproval(catalog).run(now), []);
});

test("test_run_unusableLabels_areSkipped", async () => {
  const catalog = service();
  await observe(catalog, [
    observation("Duplicate", {}, ["Alpha", "alpha ", "Gamma"]),
    observation("Blank", {}, ["Alpha", " ", "Gamma"]),
    observation("TooLong", {}, ["Alpha", "B".repeat(81), "Gamma"]),
    observation("Unnamed", { name: "  " }),
  ]);

  assert.deepEqual(await new AutomaticApproval(catalog).run(now), []);
});

test("test_run_brokenStructure_isSkipped", async () => {
  const catalog = service();
  const wrongCollateral = observation("WrongMint");
  wrongCollateral.legs[1]!.collateralMint = "other-mint";
  // Nine outcomes is one more than the screens and the buy flow support; one outcome is not a market.
  const fourLegs = observation("NineLegs", {}, ["A", "B", "C", "D", "E", "F", "G", "H", "I"]);
  const oneLeg = observation("OneLeg", {}, ["A"]);
  const resolved = observation("Resolved", { resolved: true, winningLeg: 1 });
  await observe(catalog, [wrongCollateral, fourLegs, oneLeg, resolved]);

  assert.deepEqual(await new AutomaticApproval(catalog).run(now), []);
});

test("markets with two to eight outcomes are listed, with rules written for their own outcome count", async () => {
  const catalog = service();
  const two = observation("TwoLegs", {}, ["Yes", "No"]);
  const four = observation("FourLegs", {}, ["A", "B", "C", "D"]);
  const eight = observation("EightLegs", {}, ["A", "B", "C", "D", "E", "F", "G", "H"]);
  await observe(catalog, [two, four, eight]);

  assert.deepEqual((await new AutomaticApproval(catalog).run(now)).sort(), ["EightLegs", "FourLegs", "TwoLegs"]);
  assert.match(automaticReview(two).normalResolution, /one of the two outcomes .* the other NO/);
  assert.match(automaticReview(two).cancellationRules, /settles both outcomes NO/);
  assert.match(automaticReview(four).normalResolution, /one of the four outcomes .* the other three NO/);
  assert.match(automaticReview(eight).cancellationRules, /settles all eight outcomes NO/);
  assert.equal(automaticReview(eight).outcomes.length, 8);
});

test("test_run_liveLimit_listsTheSoonestToCloseFirst", async () => {
  const catalog = service();
  const later = observation("Later", { endUnix: now + 9 * 3600 });
  const sooner = observation("Sooner", { endUnix: now + 3 * 3600 });
  await observe(catalog, [later, sooner]);

  assert.deepEqual(await new AutomaticApproval(catalog, 1).run(now), ["Sooner"]);
  assert.deepEqual(await new AutomaticApproval(catalog, 1).run(now), []);
});

test("test_run_creatorWithOverdueResults_isNotListed", async () => {
  const catalog = service();
  const late = now - 8 * 24 * 3600;
  const overdue = (address: string) => observation(address, { startUnix: late - 3600, endUnix: late });
  await observe(catalog, [overdue("LateOne"), observation()], false);
  await observe(catalog, [observation()]);
  // One overdue market is tolerated.
  assert.equal((await catalog.creators(now)).get("creator")?.overdue, 1);
  assert.deepEqual(await new AutomaticApproval(catalog).run(now), [observation().groupAddress]);

  const second = service();
  await observe(second, [overdue("LateOne"), overdue("LateTwo"), observation()], false);
  await observe(second, [observation()]);
  assert.equal((await second.creators(now)).get("creator")?.overdue, 2);
  assert.deepEqual(await new AutomaticApproval(second).run(now), []);
});

test("test_applyRead_recordsWhenAResultIsFirstSeen", async () => {
  const catalog = service();
  const open = observation();
  const resolved = { ...open, resolved: true, winningLeg: 1, observedAtUnix: now + 50 };
  await observe(catalog, [open]);
  assert.equal((await catalog.get(open.groupAddress))?.resolvedSeenUnix, null);
  await catalog.applyRead([resolved], now + 50, false);
  assert.equal((await catalog.get(open.groupAddress))?.resolvedSeenUnix, now + 50);
  await catalog.applyRead([{ ...resolved, observedAtUnix: now + 90 }], now + 90, false);
  assert.equal((await catalog.get(open.groupAddress))?.resolvedSeenUnix, now + 50);

  // A market that was already resolved when first read has no recorded time.
  const other = service();
  await other.applyRead([{ ...observation("Old"), resolved: true, winningLeg: 0 }], now, false);
  assert.equal((await other.get("Old"))?.resolvedSeenUnix, null);
});
