import assert from "node:assert/strict";
import test from "node:test";
import type { OutcomeChoiceView, OutcomeRouteView } from "@paritypilot/domain";
import { creatorAllowsFill, currentPricePpm, limitFromCents, limitOrderProblem, matchLimitOrder } from "../../src/lib/limit-orders";

const route = (kind: "direct" | "indirect", pricePpm: string | null): OutcomeRouteView => pricePpm === null
  ? { available: false, route: kind, reason: "No price." }
  : { available: true, route: kind, side: kind === "direct" ? "yes" : "no", legs: [], spendMicro: "5000000", winPayoutMicro: "12000000", otherwisePayoutMicro: "0",
      allNoPayoutMicro: "0", atRiskMicro: "5000000", winProfitMicro: "7000000", expectedWinProfitMicro: "7000000", effectivePricePpm: pricePpm };
const choice = (direct: string | null, indirect: string | null, atRisk = "5000000"): OutcomeChoiceView =>
  ({ leg: 1, label: "Beta", comparedAtRiskMicro: atRisk, direct: route("direct", direct), indirect: route("indirect", indirect), cheaper: null, advantageMicro: null });
const order = (limitPricePpm: string) => ({ leg: 1, limitPricePpm, atRiskMicro: "5000000" });

test("a limit is read from cents and must be a real price", () => {
  assert.equal(limitFromCents("42.5"), 425_000n);
  assert.equal(limitFromCents(" 7 "), 70_000n);
  assert.equal(limitFromCents("0.25"), 2_500n);
  for (const bad of ["", "0", "100", "abc", "-3", "12.345", "1e2"]) assert.equal(limitFromCents(bad), null, bad);
});

test("an order fills only at or under its limit, by the cheaper allowed way", () => {
  assert.equal(matchLimitOrder(order("400000"), choice("420000", "450000"), true), null);
  assert.equal(matchLimitOrder(order("420000"), choice("420000", "450000"), true)?.route, "direct");
  const viaOthers = matchLimitOrder(order("400000"), choice("420000", "390000"), true);
  assert.equal(viaOthers?.route, "indirect");
  assert.equal(viaOthers?.pricePpm, 390_000n);
});

test("buying YES is left out when the cancellation rules are not confirmed", () => {
  assert.equal(matchLimitOrder(order("430000"), choice("420000", "450000"), false), null);
  assert.equal(matchLimitOrder(order("460000"), choice("420000", "450000"), false)?.route, "indirect");
  assert.equal(currentPricePpm(choice("420000", "450000"), false), 450_000n);
  assert.equal(currentPricePpm(choice("420000", "450000"), true), 420_000n);
});

test("prices for another outcome, another amount, or no price never fill an order", () => {
  assert.equal(matchLimitOrder({ ...order("990000"), leg: 0 }, choice("420000", "450000"), true), null);
  assert.equal(matchLimitOrder(order("990000"), choice("420000", "450000", "2500000"), true), null);
  assert.equal(matchLimitOrder(order("990000"), choice(null, null), true), null);
  assert.equal(matchLimitOrder(order("990000"), choice("-100", "0"), true), null);
  assert.equal(matchLimitOrder(order("990000"), undefined, true), null);
});

test("an order needs a price, at least a dollar at risk, and room among the open orders", () => {
  const ok = { limitPricePpm: 400_000n, atRiskMicro: 5_000_000n, maxAtRiskMicro: 5_000_000n, openOrders: 0 };
  assert.equal(limitOrderProblem(ok), null);
  assert.match(limitOrderProblem({ ...ok, limitPricePpm: null })!, /limit price/);
  assert.match(limitOrderProblem({ ...ok, atRiskMicro: 500_000n })!, /at least/);
  assert.match(limitOrderProblem({ ...ok, maxAtRiskMicro: 2_000_000n })!, /more than this market takes/);
  assert.match(limitOrderProblem({ ...ok, openOrders: 5 })!, /Cancel one/);
});

test("an order that asks for a settled creator waits until the creator has named a result", () => {
  assert.equal(creatorAllowsFill({}, undefined), true);
  assert.equal(creatorAllowsFill({ settledCreatorOnly: false }, { settled: 0 }), true);
  assert.equal(creatorAllowsFill({ settledCreatorOnly: true }, { settled: 0 }), false);
  assert.equal(creatorAllowsFill({ settledCreatorOnly: true }, undefined), false);
  assert.equal(creatorAllowsFill({ settledCreatorOnly: true }, { settled: 2 }), true);
});
