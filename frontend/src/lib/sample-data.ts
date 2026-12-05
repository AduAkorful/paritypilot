/**
 * Made-up wallet records for previewing Portfolio without a wallet. Loaded only in development, only when the
 * address carries `?sample=1` (see sample-mode.ts). Nothing here is read from Devnet and none of it is sent anywhere.
 */
import { manualBasketStatus } from "@paritypilot/domain";
import type {
  ManualBasket, ManualLeg, ManualLegStatus, PortfolioAmount, PortfolioBasket, PortfolioHolding, PortfolioPosition,
  UnresolvedWalletAttempt, WalletActivity, WalletActivityEntry, WalletPositions,
} from "@paritypilot/domain";

const WALLET = "SAMPLE-WALLET";
const MICRO_PER_CENT = 10_000n;
const HOUR = 3_600;
const DAY = 24 * HOUR;
const SLOT_NOW = 431_205_117;
const SLOTS_PER_SECOND = 2.5;
const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

type Side = "yes" | "no";
type Market = { address: string; name: string; outcomes: [string, string, string] };

const markets = {
  sol: { address: "SAMPLE-MARKET-1", name: "SOL price on 12 Dec", outcomes: ["Below $120", "$120 to $150", "Above $150"] },
  derby: { address: "SAMPLE-MARKET-2", name: "Derby result, 13 Dec", outcomes: ["Home win", "Draw", "Away win"] },
  rates: { address: "SAMPLE-MARKET-3", name: "Rate decision, November meeting", outcomes: ["Cut", "Hold", "Raise"] },
  eth: { address: "SAMPLE-MARKET-4", name: "ETH price at year end", outcomes: ["Below $1,800", "$1,800 to $2,400", "Above $2,400"] },
  inflation: { address: "SAMPLE-MARKET-5", name: "Inflation print for November", outcomes: ["Below 2.8%", "2.8% to 3.0%", "Above 3.0%"] },
  cup: { address: "SAMPLE-MARKET-6", name: "Cup final, 28 Nov", outcomes: ["Home win", "Draw", "Away win"] },
} satisfies Record<string, Market>;

const legAddress = (market: Market, leg: number) => `${market.address}-OUTCOME-${leg + 1}`;
const micro = (cents: number) => (BigInt(cents) * MICRO_PER_CENT).toString();
const collateral = (cents: number): PortfolioAmount => ({ amount: micro(cents), decimals: 6, symbol: "mUSDC" });
const outcomeShares = (cents: number): PortfolioAmount => ({ amount: micro(cents), decimals: 6, symbol: "OUTCOME" });

/** A long, obviously made-up signature, so rows wrap the way real ones do. */
function signature(seed: number): string {
  let state = seed * 2_654_435_761 % 4_294_967_296;
  let body = "";
  for (let index = 0; index < 80; index++) {
    state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    body += BASE58[state % BASE58.length];
  }
  return `SAMPLE${body}`;
}

type LegPlan = {
  status: ManualLegStatus;
  /** Shares this basket holds on its own side, in hundredths. */
  held?: number;
  /** What those shares cost, in cents. */
  cost?: number;
  /** Shares the buy returned, when they are no longer held. Defaults to `held`. */
  acquired?: number;
  position?: Partial<PortfolioPosition>;
};
type BasketPlan = {
  id: string; market: Market; side: Side; budgetCents: number; startedSecondsAgo: number; seed: number;
  lifecycle: PortfolioPosition["lifecycle"]; legs: [LegPlan, LegPlan, LegPlan];
};

const plans: BasketPlan[] = [
  {
    id: "sample-partly-bought", market: markets.sol, side: "no", budgetCents: 2_500, startedSecondsAgo: 2 * HOUR, seed: 10, lifecycle: "active",
    legs: [{ status: "reconciled", held: 1_310, cost: 821 }, { status: "reconciled", held: 1_310, cost: 836 }, { status: "failed" }],
  },
  {
    id: "sample-confirming", market: markets.derby, side: "yes", budgetCents: 1_000, startedSecondsAgo: 20 * 60, seed: 20, lifecycle: "active",
    legs: [{ status: "reconciled", held: 1_020, cost: 331 }, { status: "submitted" }, { status: "ready" }],
  },
  {
    id: "sample-payout-ready", market: markets.rates, side: "no", budgetCents: 5_000, startedSecondsAgo: 9 * DAY, seed: 30, lifecycle: "resolved",
    legs: [
      { status: "reconciled", held: 2_640, cost: 1_642, position: { settlementStatus: "claim_candidate", claimable: collateral(2_640) } },
      { status: "reconciled", held: 2_640, cost: 1_705, position: { settlementStatus: "no_winning_balance" } },
      { status: "reconciled", held: 2_640, cost: 1_618, position: { settlementStatus: "claim_candidate", claimable: collateral(2_640) } },
    ],
  },
  {
    id: "sample-open-eth", market: markets.eth, side: "no", budgetCents: 2_500, startedSecondsAgo: 3 * DAY, seed: 40, lifecycle: "active",
    legs: [{ status: "reconciled", held: 1_320, cost: 805 }, { status: "reconciled", held: 1_320, cost: 844 }, { status: "reconciled", held: 1_320, cost: 831 }],
  },
  {
    id: "sample-open-inflation", market: markets.inflation, side: "yes", budgetCents: 10_000, startedSecondsAgo: DAY, seed: 50, lifecycle: "active",
    legs: [{ status: "reconciled", held: 10_180, cost: 3_120 }, { status: "reconciled", held: 10_180, cost: 4_275 }, { status: "reconciled", held: 10_180, cost: 2_560 }],
  },
  {
    id: "sample-settled", market: markets.cup, side: "no", budgetCents: 2_000, startedSecondsAgo: 12 * DAY, seed: 60, lifecycle: "resolved",
    legs: [
      { status: "reconciled", held: 0, acquired: 1_060, position: { settlementStatus: "already_claimed", recordedProceeds: collateral(1_060), recordedRealizedResult: collateral(372) } },
      { status: "reconciled", held: 0, acquired: 1_060, position: { settlementStatus: "already_claimed", recordedProceeds: collateral(0), recordedRealizedResult: collateral(-694) } },
      { status: "reconciled", held: 0, acquired: 1_060, position: { settlementStatus: "already_claimed", recordedProceeds: collateral(1_060), recordedRealizedResult: collateral(451) } },
    ],
  },
];

const bought = (leg: LegPlan) => leg.status === "reconciled";

function basket(plan: BasketPlan, nowUnix: number): PortfolioBasket {
  const legs = plan.legs.map((leg, index): ManualLeg => {
    const sent = leg.status !== "ready";
    return {
      address: legAddress(plan.market, index), status: leg.status,
      attemptId: sent ? `${plan.id}-attempt-${index + 1}` : null, quoteId: sent ? `${plan.id}-quote-${index + 1}` : null,
      signature: sent ? signature(plan.seed + index) : null,
      acquiredMicro: bought(leg) ? micro(leg.acquired ?? leg.held ?? 0) : null,
    };
  }) as ManualBasket["legs"];
  const record: ManualBasket = { id: plan.id, wallet: WALLET, acknowledged: true, stopped: false, legs };
  return {
    id: plan.id, groupAddress: plan.market.address, budgetMicro: micro(plan.budgetCents), strategy: plan.side,
    groupName: plan.market.name, createdAtUnix: nowUnix - plan.startedSecondsAgo, version: 1, basket: record, status: manualBasketStatus(record),
  };
}

function holding(plan: BasketPlan, legIndex: number, side: Side): PortfolioHolding {
  const leg = plan.legs[legIndex]!;
  const held = side === plan.side ? leg.held ?? 0 : 0;
  const cost = held > 0 && leg.cost !== undefined ? collateral(leg.cost) : null;
  return {
    mint: `${legAddress(plan.market, legIndex)}-${side.toUpperCase()}`, side, slot: SLOT_NOW.toString(), status: "matched",
    quantity: outcomeShares(held), remainingCost: held > 0 ? cost : collateral(0),
    attribution: held > 0 ? [{ basketId: plan.id, quantity: outcomeShares(held), remainingCost: cost }] : [],
  };
}

function positions(plan: BasketPlan, nowUnix: number): PortfolioPosition[] {
  return plan.legs.map((leg, legIndex): PortfolioPosition => {
    const market = legAddress(plan.market, legIndex);
    const settled = leg.position?.settlementStatus === "already_claimed";
    return {
      market, group: plan.market.address, legIndex, label: plan.market.outcomes[legIndex]!, groupName: plan.market.name,
      sources: ["basket"], lifecycle: plan.lifecycle, settlementStatus: "pending_resolution",
      observedAtUnix: nowUnix - (settled ? 5 * DAY + legIndex * 60 : 30),
      claimable: null, claimBlockers: [],
      latestClaim: settled ? { id: `${plan.id}-claim-${legIndex + 1}`, signature: signature(plan.seed + 5 + legIndex), state: "reconciled" } : null,
      holdings: [holding(plan, legIndex, "yes"), holding(plan, legIndex, "no")],
      recordedProceeds: null, recordedRealizedResult: null, liquidationValue: null, ledgerCoverage: "provided_receipts_only",
      receipts: bought(leg) ? (settled ? 2 : 1) : 0, ledgerIssues: 0,
      ...leg.position,
    };
  });
}

export function sampleWalletPositions(): WalletPositions {
  const nowUnix = Math.floor(Date.now() / 1000);
  return {
    wallet: WALLET, asOfUnix: nowUnix,
    markets: plans.flatMap(plan => positions(plan, nowUnix)), nextMarketCursor: null,
    baskets: plans.map(plan => basket(plan, nowUnix)), nextBasketCursor: null,
    coverage: { inventorySlot: SLOT_NOW.toString(), inventoryUnavailable: false, truncated: false, unmatchedMintCount: 0, historyIncomplete: true },
    walletTotals: null,
  };
}

function receipt(seed: number, secondsAgo: number, market: string, detail: Pick<WalletActivityEntry, "trade" | "claim">, outcome: WalletActivityEntry["outcome"] = "success"): WalletActivityEntry {
  const id = signature(seed);
  return {
    signature: id, explorerUrl: `https://explorer.solana.com/tx/${id}?cluster=devnet`,
    slot: Math.round(SLOT_NOW - secondsAgo * SLOTS_PER_SECOND).toString(), transactionIndex: seed % 40 + 3,
    markets: [market], outcome, walletFeeLamports: "5000", evidence: "verified", ...detail,
  };
}

function buys(plan: BasketPlan): WalletActivityEntry[] {
  return plan.legs.flatMap((leg, index) => {
    if (leg.status !== "reconciled" && leg.status !== "failed") return [];
    const market = legAddress(plan.market, index);
    const trade = { kind: "buy" as const, mint: `${market}-${plan.side.toUpperCase()}`, quantityMicro: micro(leg.held ?? 0), collateralMicro: micro(leg.cost ?? 0) };
    const failed = leg.status === "failed";
    // A failed transaction moved nothing, so its receipt carries no trade.
    return [receipt(plan.seed + index, plan.startedSecondsAgo - index * 40, market, { trade: failed ? null : trade, claim: null }, failed ? "failed" : "success")];
    // Receipts are listed newest first, so the third buy of a basket comes before its first.
  }).reverse();
}

function claims(plan: BasketPlan): WalletActivityEntry[] {
  return plan.legs.map((leg, index) => {
    const market = legAddress(plan.market, index);
    const paid = leg.position?.recordedProceeds?.amount ?? "0";
    const won = BigInt(paid) > 0n;
    const claim = { yesMint: `${market}-YES`, noMint: `${market}-NO`, winningSide: won ? plan.side : plan.side === "no" ? "yes" as const : "no" as const,
      yesBurnMicro: "0", noBurnMicro: micro(leg.acquired ?? 0), collateralMicro: paid };
    return receipt(plan.seed + 5 + index, 5 * DAY + index * 60, market, { trade: null, claim });
  });
}

export function sampleWalletActivity(): WalletActivity {
  const [partlyBought, confirming, , openEth, openInflation, settled] = plans as [BasketPlan, BasketPlan, BasketPlan, BasketPlan, BasketPlan, BasketPlan];
  const waiting: UnresolvedWalletAttempt = {
    id: `${confirming.id}-attempt-2`, kind: "trade", market: legAddress(confirming.market, 1), signature: signature(confirming.seed + 1),
    state: "submitted", basketId: confirming.id, group: confirming.market.address, legIndex: 1,
  };
  return {
    wallet: WALLET,
    entries: [...buys(confirming), ...buys(partlyBought), ...buys(openInflation), ...buys(openEth), ...claims(settled)],
    nextCursor: null, unresolvedAttempts: [waiting], unresolvedTruncated: false,
    coverage: "provided_receipts_only", historyIncomplete: true, walletTotals: null,
  };
}

/** Names for the made-up outcome markets, since they are not in the reviewed catalog. */
export function sampleMarketLabels(): Record<string, string> {
  return Object.fromEntries(Object.values(markets).flatMap(market =>
    market.outcomes.map((outcome, index) => [legAddress(market, index), `${market.name} · ${outcome}`])));
}

/** The made-up response for one signed read, picked by the same purpose and key the real read uses. */
export function sampleFor(purpose: string, key: string): unknown {
  if (purpose === "portfolio" && key.startsWith("positions:")) return sampleWalletPositions();
  if (purpose === "portfolio" && key.startsWith("activity:")) return sampleWalletActivity();
  throw new Error("There is no sample data for this part of the app yet.");
}
