import { MUSDC_DECIMALS, type TokenAmount } from "./types.js";
import { musdc } from "./surplus.js";

/** Ordered by a stable, unique acquisition sequence supplied by the ledger. */
export type AccountingLot = {
  id: string;
  basketId: string | null;
  mint: string;
  sequence: bigint;
  quantity: TokenAmount;
  remainingCost: TokenAmount | null;
};
export type FifoAllocation = {
  lotId: string;
  basketId: string | null;
  quantity: TokenAmount;
  proceeds: TokenAmount;
  allocatedCost: TokenAmount | null;
  collateralResult: TokenAmount | null;
};
export type FifoResult = { allocations: FifoAllocation[]; remainingLots: AccountingLot[] };

/**
 * Allocates an already confirmed, reconciled disposition of one mint in FIFO order.
 * Proceeds are net of collateral costs; SOL fees are tracked independently.
 * Integer division rounds down per partial lot; the final allocation receives
 * proceeds remainder and a fully consumed lot receives its full remaining cost.
 */
export function allocateFifo(lots: readonly AccountingLot[], mint: string, quantity: TokenAmount, proceeds: TokenAmount): FifoResult {
  validateAmount(quantity);
  validateCollateral(proceeds);
  if (!mint || quantity.amount <= 0n) throw new Error("Invalid disposition");
  if (new Set(lots.map((lot) => lot.id)).size !== lots.length || new Set(lots.map((lot) => lot.sequence.toString())).size !== lots.length) throw new Error("Duplicate lot identity or sequence");
  for (const lot of lots) {
    if (!lot.id || lot.mint !== mint || lot.sequence < 0n) throw new Error("Invalid lot identity or mint");
    validateAmount(lot.quantity);
    if (lot.quantity.amount <= 0n || lot.quantity.symbol !== quantity.symbol) throw new Error("Invalid lot quantity");
    if (lot.remainingCost !== null) validateCollateral(lot.remainingCost);
  }
  const ordered = [...lots].sort((a, b) => a.sequence < b.sequence ? -1 : a.sequence > b.sequence ? 1 : 0);
  if (ordered.reduce((sum, lot) => sum + lot.quantity.amount, 0n) < quantity.amount) throw new Error("Disposition exceeds known lots");
  let left = quantity.amount;
  let unallocatedProceeds = proceeds.amount;
  const allocations: FifoAllocation[] = [];
  const remainingLots: AccountingLot[] = [];
  for (const lot of ordered) {
    if (left === 0n) { remainingLots.push({ ...lot, quantity: { ...lot.quantity }, remainingCost: lot.remainingCost && { ...lot.remainingCost } }); continue; }
    const consumed = lot.quantity.amount < left ? lot.quantity.amount : left;
    const cost = lot.remainingCost === null ? null : consumed === lot.quantity.amount ? lot.remainingCost.amount : lot.remainingCost.amount * consumed / lot.quantity.amount;
    const lotProceeds = consumed === left ? unallocatedProceeds : proceeds.amount * consumed / quantity.amount;
    left -= consumed;
    unallocatedProceeds -= lotProceeds;
    allocations.push({
      lotId: lot.id, basketId: lot.basketId, quantity: { ...lot.quantity, amount: consumed }, proceeds: musdc(lotProceeds),
      allocatedCost: cost === null ? null : musdc(cost), collateralResult: cost === null ? null : musdc(lotProceeds - cost),
    });
    if (consumed < lot.quantity.amount) remainingLots.push({ ...lot, quantity: { ...lot.quantity, amount: lot.quantity.amount - consumed }, remainingCost: cost === null ? null : musdc(lot.remainingCost!.amount - cost) });
  }
  return { allocations, remainingLots };
}

/** Full-wallet one-market claim allocation after the one claim is confirmed and balances reconciled. */
export function allocateFullMarketClaim(input: {
  yesMint: string; noMint: string; yesBalance: TokenAmount; noBalance: TokenAmount;
  yesLots: readonly AccountingLot[]; noLots: readonly AccountingLot[];
  winningSide: "yes" | "no"; collateralReceived: TokenAmount;
}): { yes: FifoResult; no: FifoResult } {
  validateAmount(input.yesBalance); validateAmount(input.noBalance); validateCollateral(input.collateralReceived);
  if (!input.yesMint || !input.noMint || input.yesMint === input.noMint) throw new Error("Expected distinct outcome mints");
  if (input.yesBalance.amount + input.noBalance.amount === 0n) throw new Error("No claimable holdings");
  if ((input.winningSide === "yes" ? input.yesBalance : input.noBalance).amount === 0n && input.collateralReceived.amount !== 0n) throw new Error("Proceeds lack a winning balance");
  function side(mint: string, balance: TokenAmount, lots: readonly AccountingLot[], wins: boolean): FifoResult {
    if (lots.reduce((sum, lot) => sum + lot.quantity.amount, 0n) !== balance.amount) throw new Error("Full-wallet balance is not reconciled to lots");
    if (balance.amount === 0n) {
      if (lots.length !== 0) throw new Error("Unexpected zero-balance lots");
      return { allocations: [], remainingLots: [] };
    }
    return allocateFifo(lots, mint, balance, wins ? input.collateralReceived : musdc(0n));
  }
  if (input.winningSide !== "yes" && input.winningSide !== "no") throw new Error("Unknown winning side");
  return { yes: side(input.yesMint, input.yesBalance, input.yesLots, input.winningSide === "yes"), no: side(input.noMint, input.noBalance, input.noLots, input.winningSide === "no") };
}

function validateAmount(value: TokenAmount): void {
  if (!value || typeof value.amount !== "bigint" || value.amount < 0n || value.decimals !== MUSDC_DECIMALS || !value.symbol) throw new Error("Expected a non-negative six-decimal amount");
}
function validateCollateral(value: TokenAmount): void {
  validateAmount(value);
  if (value.symbol !== "mUSDC") throw new Error("Expected mUSDC");
}
