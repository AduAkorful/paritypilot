import type { WalletReceipt } from "./ledger.js";
import type { ManualBasket, manualBasketStatus } from "./manual-execution.js";
import type { SettlementView } from "./settlement.js";
import type { BasketSaleQuote } from "./wallet-workflow-contract.js";
import type { settlementLifecycle } from "./settlement-preview.js";

export type PortfolioAmount = { amount: string; decimals: number; symbol: string };
export type PortfolioHolding = {
  mint: string;
  side: "yes" | "no";
  slot: string | null;
  status: "matched" | "untracked_balance" | "unavailable";
  quantity: PortfolioAmount | null;
  remainingCost: PortfolioAmount | null;
  attribution: Array<{ basketId: string | null; quantity: PortfolioAmount; remainingCost: PortfolioAmount | null }> | null;
};
export type PortfolioPosition = {
  market: string;
  group: string | null;
  legIndex: number | null;
  label: string;
  groupName: string | null;
  sources: string[];
  lifecycle: ReturnType<typeof settlementLifecycle>;
  settlementStatus: SettlementView["status"];
  observedAtUnix: number | null;
  claimable: PortfolioAmount | null;
  claimBlockers: string[];
  latestClaim: { id: string; signature: string; state: string } | null;
  holdings: PortfolioHolding[];
  recordedProceeds: PortfolioAmount | null;
  recordedRealizedResult: PortfolioAmount | null;
  liquidationValue: null;
  ledgerCoverage: "provided_receipts_only";
  receipts: number | null;
  ledgerIssues: number | null;
};
export type PortfolioBasket = {
  id: string;
  groupAddress: string;
  budgetMicro: string;
  strategy?: "yes" | "no";
  /** Optional for compatibility with older authenticated Positions responses. */
  groupName?: string | null;
  createdAtUnix?: number | null;
  /** The name of each outcome, in the order of the basket's buys. Null where the catalog has no name. */
  legLabels?: (string | null)[];
  version: number;
  /** Present for a complete basket on a market that is trading and priced. */
  sale?: BasketSaleQuote | null;
  basket: ManualBasket;
  status: ReturnType<typeof manualBasketStatus>;
} | {
  id: string;
  groupAddress: string;
  budgetMicro: string;
  strategy?: "yes" | "no";
  /** Optional for compatibility with older authenticated Positions responses. */
  groupName?: string | null;
  createdAtUnix?: number | null;
  legLabels?: undefined;
  version: null;
  basket: null;
  status: "unavailable";
};
export type WalletPositions = {
  wallet: string;
  asOfUnix: number;
  markets: PortfolioPosition[];
  nextMarketCursor: string | null;
  baskets: PortfolioBasket[];
  nextBasketCursor: string | null;
  coverage: {
    inventorySlot: string | null;
    inventoryUnavailable: boolean;
    truncated: boolean;
    unmatchedMintCount: number | null;
    historyIncomplete: true;
  };
  walletTotals: null;
};

export type WalletActivityEntry = {
  signature: string;
  explorerUrl: string;
  slot: string;
  transactionIndex: number;
  markets: string[];
  outcome: WalletReceipt["outcome"] | "unavailable";
  walletFeeLamports: string | null;
  trade: WalletReceipt["trade"];
  claim: WalletReceipt["claim"] | null;
  evidence: "verified" | "ambiguous";
};
export type UnresolvedWalletAttempt = {
  id: string; kind: "trade" | "claim"; market: string; signature: string; state: string;
  basketId?: string;
  group?: string;
  legIndex: number;
};
export type WalletActivity = {
  wallet: string;
  entries: WalletActivityEntry[];
  nextCursor: string | null;
  unresolvedAttempts: UnresolvedWalletAttempt[];
  unresolvedTruncated: boolean;
  coverage: "provided_receipts_only";
  historyIncomplete: true;
  walletTotals: null;
};
