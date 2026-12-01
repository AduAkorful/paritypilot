import type { WalletReceipt } from "./ledger.js";
import { MAX_BUDGET_MICRO } from "./surplus.js";
const positive = (value: string) => /^[1-9][0-9]*$/.test(value);
export function validTrackingBudget(value: string): boolean {
  return positive(value) && value.length <= MAX_BUDGET_MICRO.toString().length && BigInt(value) <= MAX_BUDGET_MICRO;
}
export function commitmentFitsBudget(budgetMicro: string, existingInputs: readonly string[], nextInput: string): boolean {
  if (!validTrackingBudget(budgetMicro) || !positive(nextInput) || existingInputs.some(v => !positive(v))) return false;
  return existingInputs.reduce((sum, value) => sum + BigInt(value), BigInt(nextInput)) <= BigInt(budgetMicro);
}
export function receiptMatchesManualPurchase(receipt: WalletReceipt, expected: { mint: string; inputMicro: string; minimumMicro: string }): boolean {
  const trade = receipt.trade;
  return receipt.outcome === "success" && trade?.kind === "buy" && trade.mint === expected.mint && [trade.quantityMicro, trade.collateralMicro, expected.inputMicro, expected.minimumMicro].every(positive) && BigInt(trade.quantityMicro) >= BigInt(expected.minimumMicro) && BigInt(trade.collateralMicro) <= BigInt(expected.inputMicro);
}
