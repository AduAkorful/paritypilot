import test from "node:test";
import assert from "node:assert/strict";
import { valueSimulatedExit, type ExitSimulation } from "../src/exit-valuation.js";
import { projectWalletLedger, type WalletReceipt } from "../src/ledger.js";
const receipt: WalletReceipt = { cluster: "devnet", programId: "program", collateralMint: "c", market: "m", wallet: "w", signature: "buy", slot: "10", transactionIndex: 0, finality: "finalized", outcome: "success", walletFeeLamports: "5000", balances: [{ account: "cash", mint: "c", decimals: 6, preMicro: "100", postMicro: "85" }, { account: "tokens", mint: "n", decimals: 6, preMicro: "0", postMicro: "20" }], trade: { kind: "buy", mint: "n", quantityMicro: "20", collateralMicro: "15" } };
const sample: ExitSimulation = { mint: "n", quantityMicro: "20", quotedOutputMicro: "12", minimumOutputMicro: "10", beforeCollateralMicro: "85", afterCollateralMicro: "96", afterInputMicro: "0", beforeOtherMicro: "3", afterOtherMicro: "3", sourceSlot: "11", quotedAtUnix: 100 };
test("full-balance simulated exit uses exact known FIFO cost and preserves negative unrealized results", () => {
 const v = valueSimulatedExit(sample, projectWalletLedger([receipt], "w", "c"), 10n, 103);
 assert.equal(v.simulatedProceeds.amount, 11n); assert.equal(v.remainingCost?.amount, 15n); assert.equal(v.estimatedUnrealizedResult?.amount, -4n); assert.equal(v.validUntilUnix, 105);
 assert.equal(v.minimumProceeds.decimals, 6);
});
test("untracked or mismatched holdings never acquire a fictional cost basis", () => {
 for (const receipts of [[], [{ ...receipt, trade: null }]]) {
  const v = valueSimulatedExit(sample, projectWalletLedger(receipts, "w", "c"), 10n, 101);
  assert.equal(v.remainingCost, null); assert.equal(v.estimatedUnrealizedResult, null);
 }
 const v = valueSimulatedExit({ ...sample, quantityMicro: "21" }, projectWalletLedger([receipt], "w", "c"), 10n, 101);
 assert.equal(v.costBasisStatus, "unknown");
});
test("stale, below-floor, partial and cross-mint simulations are rejected", () => {
 const ledger = projectWalletLedger([receipt], "w", "c");
 for (const patch of [{ afterCollateralMicro: "94" }, { afterInputMicro: "1" }, { afterOtherMicro: "4" }, { minimumOutputMicro: "0" }, { quotedOutputMicro: "9" }, { quotedAtUnix: 99 }, { quotedAtUnix: 107 }, { quotedAtUnix: NaN }, { sourceSlot: "bad" }, { sourceSlot: "9" }, { quantityMicro: "-20" }]) {
  assert.throws(() => valueSimulatedExit({ ...sample, ...patch }, ledger, 10n, 105));
 }
});
