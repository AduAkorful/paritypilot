export const MUSDC_DECIMALS = 6;

export type TokenAmount = {
  amount: bigint;
  decimals: number;
  symbol: string;
};

export type SourceClassification = "controlled_demo" | "reviewed_external";

export type GroupIdentity = {
  cluster: "devnet";
  programId: string;
  groupAddress: string;
  legAddresses: [string, string, string];
  collateralMint: string;
  outcomeLabels: [string, string, string];
  expiryUnix: number;
  authority: string;
  source: SourceClassification;
};

export type LegTradingStatus = "active" | "cutoff" | "expired" | "resolved" | "cancelled";

export type AccruedMarketState = {
  slot: bigint;
  observedAtUnix: number;
  legAddress: string;
  /** Display-only YES price in [0, 1]. Not an input to surplus arithmetic. */
  yesPrice: number;
  reserveYes: TokenAmount;
  reserveNo: TokenAmount;
  tradingStatus: LegTradingStatus;
  resolved: boolean;
  /** 0 unresolved, 1 YES, 2 NO. */
  winningSide: 0 | 1 | 2;
};

export type QuoteLeg = {
  legAddress: string;
  direction: "usdcToNo";
  input: TokenAmount;
  expectedOutput: TokenAmount;
  minimumOutput: TokenAmount;
  fee: TokenAmount;
};

export type QuoteResult = {
  groupAddress: string;
  budget: TokenAmount;
  legs: [QuoteLeg, QuoteLeg, QuoteLeg];
  maximumSpend: TokenAmount;
  protectedPayout: TokenAmount;
  protectedSurplus: TokenAmount;
  optimisticSurplus: TokenAmount;
  cancellationPayout: TokenAmount;
  solFeeLamports: bigint;
  quotedAtUnix: number;
  sourceSlot: bigint;
  expiresAtUnix: number;
  invalidationReason: string | null;
};

export type RiskVerdict = {
  pass: boolean;
  reasonCodes: string[];
  slot: bigint;
  suggestedAction: string;
};

export type ExecutionMode = "atomic" | "manual";

export type ExecutionStatus =
  | "draft"
  | "submitted"
  | "confirmed"
  | "failed"
  | "unknown"
  | "reconciled";

export type ExecutionAttempt = {
  idempotencyKey: string;
  planFingerprint: string;
  mode: ExecutionMode;
  wallet: string;
  signatures: string[];
  status: ExecutionStatus;
};

export type PositionLot = {
  mint: string;
  quantity: TokenAmount;
  acquisitionCost: TokenAmount | null;
  costBasisKnown: boolean;
  acquisitionSignature: string | null;
};

export type ClaimStatus =
  | "available"
  | "submitted"
  | "confirmed"
  | "failed"
  | "already_claimed"
  | "not_eligible";

export type ClaimRecord = {
  legAddress: string;
  claimable: TokenAmount;
  signature: string | null;
  status: ClaimStatus;
};
