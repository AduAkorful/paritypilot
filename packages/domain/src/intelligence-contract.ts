import type { ActivityCategory, summarizeVerifiedActivity } from "./activity-metrics.js";
import type { ApprovalStatus, CatalogReason } from "./catalog.js";
import type { MarketHistoryWindow, ScannerHistory } from "./scanner-contract.js";
import type { Strategy } from "./size-analysis.js";
import type { SourceClassification } from "./types.js";

type ReceiptMetrics = ReturnType<typeof summarizeVerifiedActivity>;
type CategoryMetrics = ReceiptMetrics["categories"][number];

export type AnalyticsReport<Amount extends string | bigint = string> = {
  asOfUnix: number;
  window: MarketHistoryWindow;
  marketCoverage: "collected_observations_only";
  marketObservations: Array<{ groupAddress: string; _count: number; _min: { observedAtUnix: number | null }; _max: { observedAtUnix: number | null } }>;
  groups: Array<{ groupAddress: string; name: string; source: SourceClassification; approvalStatus: ApprovalStatus; reasons: CatalogReason[] }>;
  groupHistory: ScannerHistory | null;
  opportunityCoverage: {
    truncated: boolean;
    samples: number;
    groupsWithSamplingGaps: number;
    feeSensitivity?: Array<{ source: SourceClassification; strategy: Strategy; budgetMicro: string; feeBps: number;
      quotedSamples: number; positiveWindows: number; sampledPositiveSeconds: number }>;
    rows: Array<{ cohort: "candidate" | "reviewed"; strategy: Strategy; budgetMicro: string; quotedSamples: number;
      positiveWindows: number; sampledPositiveSeconds: number }>;
  };
  activity: Omit<ReceiptMetrics, "categories" | "claimTransactions" | "protocolFees" | "quoteToExecutionRate"> & {
    recoverySales: number;
    claimTransactions: number;
    protocolFees: { amount: Amount; decimals: number; symbol: string } | null;
    protocolFeeSwapCount: number;
    preparedFirstLeg: number;
    matchedFirstLeg: number;
    quoteToExecutionRate: number | null;
    conversionTruncated: boolean;
    conversionMissingPlan: number;
    conversion: Array<{ budgetMicro: string; category: ActivityCategory; preparations: number; firstSwaps: number; completedBaskets: number;
      completedSpendMicro: Amount; realizedBaskets: number; realizedCollateralMicro: Amount | null; walletFeeLamports: Amount; sharedWalletFeeLamports: Amount }>;
    categories: Array<Omit<CategoryMetrics, "collateralExchanged"> & {
      collateralExchanged: Omit<CategoryMetrics["collateralExchanged"], "amount"> & { amount: Amount };
    }>;
    coverage: "latest_imported_receipts_all_time";
    truncated: boolean;
    receiptsChecked: number;
    completedBaskets: Array<{ category: ActivityCategory; count: number }>;
    basketCoverage: "plans_within_loaded_receipt_evidence";
    planRecordsTruncated: boolean;
  };
  classificationAudit: Array<{ id: string; wallet: string; category: string; actor: string; reason: string; at: string }>;
  executionEnabled: false;
};

export type ActivityClassification = {
  wallet: string;
  category: ActivityCategory;
  classificationBasis: "operator_declaration";
  audited: true;
};
