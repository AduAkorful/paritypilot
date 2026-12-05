import type { basketPosition } from "./basket-position.js";
import type { ApprovalStatus } from "./catalog.js";
import type { valueSimulatedExit } from "./exit-valuation.js";
import type { LedgerAllocation, WalletReceipt } from "./ledger.js";
import type { ManualBasket, manualBasketStatus } from "./manual-execution.js";
import type { previewSettlementAllocation, settlementLifecycle } from "./settlement-preview.js";
import type { SettlementSnapshot, SettlementView } from "./settlement.js";
import type { TokenAmount } from "./types.js";

/** HTTP encodes exact integers as decimal strings while backend calculations use bigint. */
type ExactIntegers<T, Amount extends string | bigint> = T extends bigint ? Amount :
  T extends object ? { [Key in keyof T]: ExactIntegers<T[Key], Amount> } : T;

export type TrackedBasket = {
  id: string;
  wallet: string;
  groupAddress: string;
  budgetMicro: string;
  strategy?: "yes" | "no";
  /** Set when the position backs one outcome: YES on this leg, or NO on the two others, as `strategy` says. */
  targetLeg?: 0 | 1 | 2 | null;
  version: number;
  basket: ManualBasket;
  status: ReturnType<typeof manualBasketStatus>;
  attempts: Array<{ id: string; leg: number; signature: string; state: string; kind?: string }>;
  recovery: string;
  executionEnabled: false;
};

export type TrackedBasketList = {
  wallet: string;
  baskets: TrackedBasket[];
  truncated: boolean;
  executionEnabled: false;
};

/**
 * What selling everything a basket still holds returns now, beside what holding it pays. Quoted from pool state
 * after fees and price impact; every sale is priced again before it is sent.
 */
export type BasketSaleQuote = {
  observedAtUnix: number; validUntilUnix: number;
  legs: { leg: number; quantityMicro: string; expectedMicro: string; minimumMicro: string }[];
  expectedMicro: string; minimumMicro: string;
  /** What the holdings being sold cost, when the records cover all of it. */
  costMicro: string | null;
  /** The lowest payout these holdings return if held to a normal resolution. */
  holdMinimumMicro: string | null;
  /** When trading closes. No settlement time is announced onchain, so this is the earliest it can settle. */
  endUnix: number;
};

export type TrackedBasketInspection<Amount extends string | bigint = string> = TrackedBasket & {
  sale?: BasketSaleQuote | null;
  receipts?: {
    acquisitionMicro: Amount | null; reductionMicro: Amount | null; claimMicro: Amount | null;
    realizedMicro: Amount | null; feeLamports: Amount; sharedFeeLamports: Amount;
  };
  position: { observedAtUnix: number; unresolved: boolean } & ExactIntegers<ReturnType<typeof basketPosition>, Amount>;
};

export type WalletMarketSelection = { group: string; market: string; legIndex: 0 | 1 | 2 };

type SettlementAccountSummary = {
  quantity: TokenAmount;
  nonAssociatedAmount: TokenAmount;
  frozenAccounts: number;
};

type SettlementAllocation = ReturnType<typeof previewSettlementAllocation>;
type SettlementReadIdentity = WalletMarketSelection & { wallet: string; requestedAtUnix: number; claimBlockers: string[] };

export type WalletSettlement<Amount extends string | bigint = string> = SettlementReadIdentity & (
  | {
      observedAtUnix: null; status: "data_unavailable"; lifecycle: "data_unavailable"; claimEnabled: false;
      snapshot: null; preview: null; claimHistory: "not_verified";
    }
  | ExactIntegers<{
      observedAtUnix: number;
      validUntilUnix: number;
      authority: string;
      endUnix: string;
      commitment: "finalized";
      yesMint: string;
      noMint: string;
      accounts: { yes: SettlementAccountSummary; no: SettlementAccountSummary };
      snapshot: SettlementSnapshot;
      status: SettlementView["status"];
      lifecycle: ReturnType<typeof settlementLifecycle>;
      estimatedClaim: TokenAmount | null;
      holdings: SettlementAllocation["holdings"];
      preview: SettlementAllocation["preview"];
      claimEnabled: boolean;
      ledgerIssues: string[];
      historyIncomplete: true;
      walletFeeLamports: bigint;
      claimHistory: "recorded" | "not_verified";
      claimAttempt?: { id: string; state: string; signature: string; finalizedSlot: string | null };
      claimReceipt?: {
        signature: string; slot: string; claim: NonNullable<WalletReceipt["claim"]>; walletFeeLamports: string;
        allocations: LedgerAllocation[]; allocationCount: number; truncated: boolean; historyIncomplete: true;
      };
    }, Amount>
);

export type WalletExitEstimate<Amount extends string | bigint = string> = {
  wallet: string; market: string; mint: string; independentScenario: true; executionEnabled: false;
} & (
  | { status: "unavailable"; reason: string }
  | ExactIntegers<ReturnType<typeof valueSimulatedExit>, Amount> & {
      status: "simulated"; sourceSlot: string; simulationSlot: string; quotedAtUnix: number;
      networkFeeLamports: string; historyIncomplete: true;
    }
);

export type WalletMarketDirectoryEntry = {
  market: string; sources: string[]; label: string;
} & (
  | { group: null; legIndex: null; groupName: null; approvalStatus: null }
  | { group: string; legIndex: number; groupName: string; approvalStatus: ApprovalStatus; yesMint: string; noMint: string }
);

export type WalletMarketDiscovery = {
  wallet: string; markets: WalletMarketDirectoryEntry[]; nextCursor: string | null;
  inventoryObservedSlot: string | null; inventoryUnavailable: boolean; truncated: boolean; unmatchedMintCount: number | null;
  coverage: "current_catalog_and_tracked_markets"; historyIncomplete: true; executionEnabled: false;
};

/** Summarize one verified receipt only when its full claim has been allocated. */
export function summarizeClaimAllocations(
  receipt: NonNullable<Extract<WalletSettlement<string | bigint>, { observedAtUnix: number }>["claimReceipt"]>,
) {
  const { claim, allocations } = receipt;
  const burned = BigInt(claim.yesBurnMicro) + BigInt(claim.noBurnMicro);
  const attributed = allocations.reduce((sum, item) => sum + BigInt(item.quantity.amount), 0n);
  const proceeds = allocations.reduce((sum, item) => sum + BigInt(item.proceeds?.amount ?? "0"), 0n);
  const complete = !receipt.truncated && allocations.length > 0 && allocations.length === receipt.allocationCount &&
    burned === attributed && proceeds === BigInt(claim.collateralMicro) && allocations.every(item => item.proceeds !== null);
  const cost = complete && allocations.every(item => item.allocatedCost !== null)
    ? allocations.reduce((sum, item) => sum + BigInt(item.allocatedCost!.amount), 0n) : null;
  const realized = cost !== null && allocations.every(item => item.collateralResult !== null)
    ? allocations.reduce((sum, item) => sum + BigInt(item.collateralResult!.amount), 0n) : null;
  return { cost, realized };
}
