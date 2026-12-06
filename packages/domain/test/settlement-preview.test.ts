import test from "node:test";
import assert from "node:assert/strict";
import { previewSettlementAllocation, settlementLifecycle } from "../src/settlement-preview.js";
import type { LedgerProjection } from "../src/ledger.js";
import type { SettlementSnapshot } from "../src/settlement.js";
const amount = (amount: bigint, symbol = "OUTCOME") => ({ amount, decimals: 6, symbol });
function fixture() {
  const snapshot: SettlementSnapshot = { group: { kind: "normal", winningIndex: 0 }, legIndex: 1, legCount: 3, leg: { resolved: true, winningSide: "no" }, yesBalance: amount(2n, "YES"), noBalance: amount(7n, "NO"), claim: { kind: "none" }, observedAtUnix: 100, minContextSlot: 30n };
  const projection: LedgerProjection = { lots: [
    { id: "yes-a", basketId: "a", mint: "yes", sequence: 0n, quantity: amount(2n), remainingCost: amount(4n, "mUSDC") },
    { id: "no-a", basketId: "a", mint: "no", sequence: 1n, quantity: amount(3n), remainingCost: amount(2n, "mUSDC") },
    { id: "no-b", basketId: "b", mint: "no", sequence: 2n, quantity: amount(4n), remainingCost: amount(3n, "mUSDC") },
  ], activity: [], issues: [], walletFeeLamports: 0n };
  return { snapshot, projection, yesMint: "yes", noMint: "no", throughSlot: 20n, claimBlockers: [] as string[], executionUnresolved: false };
}
test("one hypothetical full-wallet claim allocates winning and losing lots across baskets without mutating them", () => {
  const f = fixture(), original = structuredClone(f);
  const result = previewSettlementAllocation(f, 105);
  assert.equal(result.preview.status, "available"); assert.equal(result.view.claimEnabled, false);
  assert.equal(result.preview.estimatedCollateral?.amount, 7n);
  assert.deepEqual(result.preview.allocations.map(a => [a.side, a.basketId, a.estimatedProceeds.amount, a.estimatedCollateralResult?.amount]), [["yes", "a", 0n, -4n], ["no", "a", 3n, 1n], ["no", "b", 4n, 1n]]);
  assert.deepEqual(f, original);
  f.snapshot.group = { kind: "cancelled" };
  assert.equal(previewSettlementAllocation(f, 105).preview.estimatedCollateral?.amount, 7n);
  f.snapshot.group = { kind: "normal", winningIndex: 1 }; f.snapshot.leg!.winningSide = "yes";
  assert.equal(previewSettlementAllocation(f, 105).preview.estimatedCollateral?.amount, 2n);
});
test("unattributed and unknown-cost lots are kept without invented profit", () => {
  const f = fixture(); f.projection.lots[1]!.basketId = null; f.projection.lots[1]!.remainingCost = null;
  const row = previewSettlementAllocation(f, 105).preview.allocations[1]!;
  assert.equal(row.basketId, null); assert.equal(row.estimatedProceeds.amount, 3n); assert.equal(row.allocatedCost, null); assert.equal(row.estimatedCollateralResult, null);
});
test("incompatible accounts, unresolved executions, missing history, mismatched and older observations block previews", () => {
  const f = fixture();
  assert.equal(previewSettlementAllocation({ ...f, claimBlockers: ["non_associated_holdings"] }, 105).preview.reason, "unsupported_token_accounts");
  assert.equal(previewSettlementAllocation({ ...f, executionUnresolved: true }, 105).preview.reason, "execution_unresolved");
  assert.equal(previewSettlementAllocation({ ...f, throughSlot: 31n }, 105).preview.reason, "balances_not_reconciled");
  f.projection.issues.push("History gap"); assert.equal(previewSettlementAllocation(f, 105).preview.reason, "history_gap");
  f.projection.issues = []; f.snapshot.noBalance = amount(8n, "NO");
  assert.equal(previewSettlementAllocation(f, 105).preview.reason, "balances_not_reconciled");
});
test("unresolved, stale, inconsistent and zero balances never imply a successful claim", () => {
  const f = fixture();
  assert.equal(previewSettlementAllocation(f, 116).preview.reason, "stale");
  f.snapshot.group = { kind: "pending" }; f.snapshot.leg = { resolved: false, winningSide: null };
  assert.equal(previewSettlementAllocation(f, 105).preview.reason, "pending_resolution");
  assert.equal(settlementLifecycle(f.snapshot, "100", 105), "resolution_pending");
  assert.equal(settlementLifecycle(f.snapshot, "200", 105), "active");
  f.snapshot.group = { kind: "normal", winningIndex: 0 };
  assert.equal(previewSettlementAllocation(f, 105).preview.reason, "pending_finalization");
  f.snapshot.leg = { resolved: true, winningSide: "yes" };
  assert.equal(previewSettlementAllocation(f, 105).preview.reason, "inconsistent");
  f.snapshot.leg = { resolved: true, winningSide: "no" }; f.snapshot.yesBalance = amount(0n); f.snapshot.noBalance = amount(0n);
  assert.equal(previewSettlementAllocation(f, 105).view.status, "no_winning_balance");
});
