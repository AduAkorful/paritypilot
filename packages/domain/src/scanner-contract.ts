import type { ApprovalStatus, CatalogLane, CatalogReason } from "./catalog.js";
import type { CreatorRecord } from "./creator.js";
import type { MarketHistoryPoint, summarizeMarketHistory } from "./market-intelligence.js";
import type { Scenario, Strategy } from "./size-analysis.js";
import type { SourceClassification } from "./types.js";

export type ScannerRow = {
  strategy?: "yes" | "no";
  groupAddress: string;
  name: string;
  authority: string;
  programId: string;
  collateralMint: string | null;
  source: SourceClassification;
  approvalStatus: ApprovalStatus;
  /** Who approved the listing: an operator who read the rules, or the automatic onchain checks. */
  reviewedBy?: "operator" | "automatic";
  /** How this market's creator has handled the results of their other markets. */
  creator?: CreatorRecord;
  outcomeLabels: string[];
  legAddresses: string[];
  endUnix: number;
  lane: CatalogLane;
  cutoffUnix: number;
  integrityOk: boolean;
  executable: false;
  reasons: CatalogReason[];
  observedAtUnix: number | null;
  slot: string | null;
  legsFinalized: boolean[] | null;
  legsWinningSides?: Array<"yes" | "no" | null>;
  winningLeg: 0 | 1 | 2 | null;
  lifecycle: "active" | "pending_start" | "resolution_pending" | "resolved" | "cancelled" | "unavailable";
  figuresAreLive: boolean;
  simulated: false;
  budgetMicro: string | null;
  sizingCoverage: "exhaustive" | "bounded" | null;
  spendMicro?: string | null;
  protectedPayoutMicro?: string | null;
  protectedSurplusMicro: string | null;
  optimisticSurplusMicro: string | null;
  protectedReturnBps: string | null;
  priceObservedAtUnix: number | null;
  yesPrices: [number, number, number] | null;
  noPrices: [number, number, number] | null;
  yesPriceSum: number | null;
  drift: number | null;
  quoteEligible: boolean;
  quoteReason: string | null;
  quotedAtUnix: number | null;
  quoteValidUntilUnix: number | null;
  quoteFresh: boolean;
  quoteState: "fresh" | "stale" | "blocked" | "unavailable";
  liquidity: null;
  solFeeLamports: null;
  solFeeNote: string;
};

export type MarketReview = {
  authority: string;
  deadlineUnix: number;
  outcomes: [{ legAddress: string; definition: string }, { legAddress: string; definition: string }, { legAddress: string; definition: string }];
  normalResolution: string;
  resolutionModel?: "exactly_one_yes_all_no_on_cancellation";
  settlementEvidence: string;
  cancellationRules: string;
  expectedSettlement?: string | null;
  settlementTimingSource?: string | null;
};

export type ScannerCatalog = {
  asOfUnix: number;
  requestedBudgetMicro: string;
  requestedStrategy?: "yes" | "no" | "both";
  connection: "current" | "stale" | "unavailable";
  lastSuccessfulRefreshUnix: number | null;
  controlledGroupAddress?: string;
  quoteCoverage?: { reviewedActive: number; fresh: number };
  executableRanking: [];
  protectedRanking: ScannerRow[];
  groups: ScannerRow[];
};
export type ScannerMarket = ScannerRow & {
  review: MarketReview;
  decisionVersion?: number;
};
export type MarketHistoryWindow = "24h" | "7d" | "30d";
export type ScannerHistory = {
  groupAddress: string;
  window: MarketHistoryWindow;
  requestedSinceUnix: number;
  asOfUnix: number;
  coverage: "collected_observations_only";
  truncated: boolean;
  sampled: boolean;
  series: Array<MarketHistoryPoint & { breakBefore: boolean }>;
  summary: ReturnType<typeof summarizeMarketHistory>;
};
export type HistoricalClosePrices = {
  groupAddress: string;
  cutoffUnix: number;
  price: {
    observedAtUnix: number;
    slot: string;
    outcomeLabels: [string, string, string];
    yesPrices: [number, number, number];
  } | null;
};
export type ScannerSizing = {
  groupAddress: string;
  strategy: Strategy;
  slippageBps: number;
  observedAtUnix: number;
  validUntilUnix: number;
  slot: string;
  scenarios: Scenario[];
  comparison?: { strategy: Strategy; scenarios: Scenario[] };
  bestTestedBudgetMicro: string | null;
  largestPositiveTestedBudgetMicro?: string | null;
  executionEnabled: false;
  simulated: false;
  solFee: "unmeasured";
  independentScenarios: true;
};
