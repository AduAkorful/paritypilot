import assert from "node:assert/strict";
import test from "node:test";
import type { PortfolioBasket, PortfolioPosition } from "@paritypilot/domain";
import { basketClaimMarkets, basketSection } from "../../src/wallet/positions-presentation.js";

function basket(status: PortfolioBasket["status"] = "complete"): PortfolioBasket {
  if (status === "unavailable") return { id: "basket", groupAddress: "group", budgetMicro: "5000000", version: null, basket: null, status };
  return { id: "basket", groupAddress: "group", budgetMicro: "5000000", version: 1, status,
    basket: { id: "basket", wallet: "wallet", acknowledged: true, stopped: false,
      legs: ["a", "b", "c"].map(address => ({ address, status: "reconciled" as const, attemptId: "attempt", quoteId: "quote", signature: "sig", acquiredMicro: "1" })) as never } };
}

function position(market: string, overrides: Partial<PortfolioPosition> = {}): PortfolioPosition {
  return { market, group: "group", legIndex: 0, label: market, groupName: "Event", sources: [], lifecycle: "active",
    settlementStatus: "pending_resolution", observedAtUnix: 10, claimable: null, claimBlockers: [], latestClaim: null,
    holdings: [{ mint: `${market}-no`, side: "no", slot: "1", status: "matched", quantity: { amount: "1", decimals: 6, symbol: "OUTCOME" }, remainingCost: null,
      attribution: [{ basketId: "basket", quantity: { amount: "1", decimals: 6, symbol: "OUTCOME" }, remainingCost: null }] },
      { mint: `${market}-yes`, side: "yes", slot: "1", status: "matched", quantity: { amount: "0", decimals: 6, symbol: "OUTCOME" }, remainingCost: null, attribution: [] }],
    recordedProceeds: null, recordedRealizedResult: null, liquidationValue: null, ledgerCoverage: "provided_receipts_only", receipts: 3, ledgerIssues: 0, ...overrides };
}

test("Positions basket groups preserve recovery, claim, open and fully reconciled states", () => {
  const active = [position("a"), position("b"), position("c")];
  assert.equal(basketSection(basket("pending"), active), "needs_recovery");
  assert.equal(basketSection(basket("partial"), active), "needs_recovery");
  assert.equal(basketSection(basket(), active), "open");
  const claimable = active.map((row, index) => index ? row : position("a", { claimable: { amount: "1", decimals: 6, symbol: "mUSDC" } }));
  assert.equal(basketSection(basket(), claimable), "ready_to_claim");
  assert.deepEqual(basketClaimMarkets(basket(), claimable).map(row => row.market), ["a"]);
  const complete = active.map(row => ({ ...row, lifecycle: "resolved" as const, holdings: row.holdings.map(holding => ({ ...holding, quantity: { ...holding.quantity!, amount: "0" } })) }));
  assert.equal(basketSection(basket(), complete), "complete");
});
