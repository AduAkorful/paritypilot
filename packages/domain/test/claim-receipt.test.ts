import assert from "node:assert/strict";
import test from "node:test";
import { summarizeClaimAllocations, type WalletSettlement } from "../src/wallet-workflow-contract.js";

type Receipt = NonNullable<Extract<WalletSettlement, { observedAtUnix: number }>["claimReceipt"]>;

test("full-wallet proceeds and FIFO realized loss stay distinct across baskets", () => {
  const amount = (amount: string, symbol = "mUSDC") => ({ amount, symbol, decimals: 6 });
  const receipt: Receipt = {
    signature: "verified", slot: "123", walletFeeLamports: "5000",
    claim: { yesMint: "yes", noMint: "no", winningSide: "no", yesBurnMicro: "2", noBurnMicro: "8", collateralMicro: "8" },
    allocations: [
      { lotId: "1", basketId: "A", quantity: amount("2", "OUTCOME"), proceeds: amount("0"), allocatedCost: amount("1"), collateralResult: amount("-1") },
      { lotId: "2", basketId: "B", quantity: amount("8", "OUTCOME"), proceeds: amount("8"), allocatedCost: amount("10"), collateralResult: amount("-2") },
    ],
    allocationCount: 2, truncated: false, historyIncomplete: true,
  };
  assert.deepEqual(summarizeClaimAllocations(receipt), { cost: 11n, realized: -3n });
  assert.deepEqual(summarizeClaimAllocations({ ...receipt, truncated: true }), { cost: null, realized: null });
  receipt.allocations[1]!.allocatedCost = null;
  receipt.allocations[1]!.collateralResult = null;
  assert.deepEqual(summarizeClaimAllocations(receipt), { cost: null, realized: null });
});
