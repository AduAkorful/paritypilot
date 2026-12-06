import assert from "node:assert/strict";
import test from "node:test";
import type { OutcomeChoiceView, OutcomeRouteView } from "@paritypilot/domain";
import { creatorLine } from "../../src/lib/creator";
import { backingSummary, bestRoute } from "../../src/lib/outcome";

const route = (kind: "direct" | "indirect", pricePpm: string | null): OutcomeRouteView => pricePpm === null
  ? { available: false, route: kind, reason: "No price." }
  : { available: true, route: kind, side: kind === "direct" ? "yes" : "no", legs: [], spendMicro: "0", winPayoutMicro: "0", otherwisePayoutMicro: "0",
      allNoPayoutMicro: "0", atRiskMicro: "0", winProfitMicro: "0", expectedWinProfitMicro: "0", effectivePricePpm: pricePpm };
const choice = (leg: number, direct: string | null, indirect: string | null, cheaper: "direct" | "indirect" | null, advantageMicro: string | null): OutcomeChoiceView =>
  ({ leg, label: `Outcome ${leg}`, comparedAtRiskMicro: "5000000", direct: route("direct", direct), indirect: route("indirect", indirect), cheaper, advantageMicro });

test("the best route is the cheaper one, with what it saves", () => {
  assert.deepEqual(bestRoute(choice(0, "462761", "547985", "direct", "1680370")), { route: "direct", pricePpm: "462761", cheaperByMicro: "1680370" });
  assert.deepEqual(bestRoute(choice(0, "300789", "151201", "indirect", "10799950")), { route: "indirect", pricePpm: "151201", cheaperByMicro: "10799950" });
});

test("one priced way is used without claiming a saving, and no price gives nothing", () => {
  assert.deepEqual(bestRoute(choice(0, "400000", null, null, null)), { route: "direct", pricePpm: "400000", cheaperByMicro: null });
  assert.equal(bestRoute(choice(0, null, null, null, null)), null);
});

test("a way that costs nothing or less is not shown as a price", () => {
  // Buying NO on the others can pay back more than it costs; that is a basket's business, not a price per $1.00.
  assert.deepEqual(bestRoute(choice(0, "386820", "-109995", "indirect", "6756554")), { route: "direct", pricePpm: "386820", cheaperByMicro: null });
});

test("a market's summary gives the price range and how many outcomes are cheaper through the others", () => {
  const summary = backingSummary([choice(0, "300789", "151201", "indirect", "10"), choice(1, "302040", "152184", "indirect", "10"), choice(2, "741893", "845154", "direct", "10"), choice(3, null, null, null, null)]);
  assert.deepEqual(summary, { priced: 3, lowPpm: "151201", highPpm: "741893", viaOthers: 2 });
  assert.equal(backingSummary([choice(0, null, null, null, null)]), null);
});

test("the creator line says what was seen and nothing more", () => {
  const record = { authority: "a", asOfUnix: 0, created: 3, ended: 2, settled: 0, cancelled: 0, awaiting: 0, overdue: 0, longestWaitSeconds: null, timedResults: 0, typicalResultSeconds: null };
  assert.equal(creatorLine(undefined), null);
  assert.equal(creatorLine(record), "Creator has named no result yet");
  assert.equal(creatorLine({ ...record, awaiting: 2 }), "Creator has 2 results waiting");
  assert.equal(creatorLine({ ...record, settled: 1, awaiting: 1 }), "Creator named 1 result, 1 waiting");
});
