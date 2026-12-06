import { MAX_OUTCOMES, validLegIndex } from "@paritypilot/domain";
import { supportedOutcomeCount } from "@paritypilot/domain";
import { OPEN_ATTEMPT_STATES } from "../execution/send-state.js";
import { basketSaleQuote, type SaleSnapshot } from "../execution/sale-quote.js";
import type { PrismaClient } from "@prisma/client";
import { PublicKey } from "@solana/web3.js";
import {
  classifySettlement, manualBasketStatus, musdc, reconcileHoldings, SETTLEMENT_MAX_AGE_SECONDS, settlementLifecycle,
  type ManualBasket, type ObservedHolding, type PortfolioAmount, type PortfolioBasket, type PortfolioHolding,
  type PortfolioPosition, type TokenAmount, type WalletPositions,
} from "@paritypilot/domain";
import { assertDevnetSendAllowed, openReadClient, readSettlementMonitoringSnapshot, readWalletOutcomeBalances, type NetworkConfig } from "@paritypilot/protocol";
import { PORTFOLIO_RPC_TIMEOUT_MS, type WalletMarketDirectory } from "./discovery.js";
import { PortfolioLedger } from "./service.js";
import type { CatalogService } from "../catalog/service.js";

const MARKET_PAGE = 8;
const BASKET_PAGE = 25;
// One page of markets is read together. Three at a time made a page of eight wait for three rounds of chain reads.
const POSITION_READS_AT_ONCE = MARKET_PAGE;
type DirectoryRow = Awaited<ReturnType<WalletMarketDirectory["discover"]>>["markets"][number];
type Ledger = Awaited<ReturnType<PortfolioLedger["read"]>>;

function wire(value: TokenAmount | null | undefined): PortfolioAmount | null {
  return value ? { ...value, amount: value.amount.toString() } : null;
}

function attributedLots(ledger: Ledger, mint: string): NonNullable<PortfolioHolding["attribution"]> {
  const buckets = new Map<string | null, { quantity: bigint; cost: bigint | null }>();
  for (const lot of ledger.lots) {
    if (lot.mint !== mint) continue;
    const id = lot.basketId ?? null;
    const value = buckets.get(id) ?? { quantity: 0n, cost: 0n };
    value.quantity += lot.quantity.amount;
    value.cost = value.cost === null || !lot.remainingCost ? null : value.cost + lot.remainingCost.amount;
    buckets.set(id, value);
  }
  return [...buckets].map(([basketId, value]) => ({
    basketId, quantity: wire({ amount: value.quantity, decimals: 6, symbol: "OUTCOME" })!,
    remainingCost: value.cost === null ? null : wire(musdc(value.cost)),
  }));
}

function recordedDispositions(ledger: Ledger | null, balancesMatched: boolean) {
  if (!ledger || !balancesMatched || ledger.issues.length) return { recordedProceeds: null, recordedRealizedResult: null };
  const dispositions = ledger.activity.flatMap(row => row.allocations);
  if (!dispositions.length) return { recordedProceeds: null, recordedRealizedResult: null };
  const total = (field: "proceeds" | "collateralResult") => dispositions.every(a => a[field] !== null)
    ? wire(musdc(dispositions.reduce((sum, a) => sum + a[field]!.amount, 0n))) : null;
  return { recordedProceeds: total("proceeds"), recordedRealizedResult: total("collateralResult") };
}

export class WalletPositionOverview {
  private readonly ledger: PortfolioLedger;

  constructor(private readonly db: PrismaClient, private readonly directory: WalletMarketDirectory, private readonly network: NetworkConfig, private readonly catalog: CatalogService, private readonly saleSnapshot: SaleSnapshot = () => null) {
    this.ledger = new PortfolioLedger(db, network.collateralMint);
  }

  async read(wallet: string, marketCursor?: string, basketCursor?: string, browserScope?: string): Promise<WalletPositions> {
    const [directory, baskets] = await Promise.all([
      this.directory.discover(wallet, marketCursor, MARKET_PAGE, browserScope), this.baskets(wallet, basketCursor, browserScope),
    ]);
    const { client, connection } = openReadClient(this.network, PORTFOLIO_RPC_TIMEOUT_MS);
    // Confirm transport just once when wallet-wide enumeration failed.
    // An unavailable chain must not stall each market lookup independently.
    let liveReads = !directory.inventoryUnavailable;
    if (!liveReads && directory.markets.length) {
      try {
        assertDevnetSendAllowed({ ...this.network, genesisHash: await connection.getGenesisHash() });
        liveReads = true;
      } catch { /* Retain records and mark balance snapshots unavailable. */ }
    }
    const markets: PortfolioPosition[] = [];
    for (let start = 0; start < directory.markets.length; start += POSITION_READS_AT_ONCE) {
      const chunk = directory.markets.slice(start, start + POSITION_READS_AT_ONCE);
      markets.push(...await Promise.all(chunk.map(row => this.position(client, wallet, row, liveReads, browserScope))));
    }
    return {
      wallet, asOfUnix: Math.floor(Date.now() / 1000), markets, nextMarketCursor: directory.nextCursor, ...baskets,
      coverage: {
        inventorySlot: directory.inventoryObservedSlot, inventoryUnavailable: directory.inventoryUnavailable,
        truncated: directory.truncated, unmatchedMintCount: directory.unmatchedMintCount, historyIncomplete: true,
      },
      walletTotals: null,
    };
  }

  private async baskets(wallet: string, cursor?: string, browserScope?: string) {
    const plans = await this.db.trackedBasketPlan.findMany({
      where: { wallet, browserScope, ...(cursor ? { id: { gt: cursor } } : {}) },
      orderBy: { id: "asc" }, take: BASKET_PAGE + 1,
      select: { id: true, groupAddress: true, budgetMicro: true, strategy: true, createdAt: true, legs: true, targetLeg: true },
    });
    const page = plans.slice(0, BASKET_PAGE);
    // A position that backs one outcome holds nothing on it, so its name cannot come from the wallet's holdings.
    const outcomeLabels = new Map<string, string>();
    const groupNames = new Map(await Promise.all([...new Set(page.map(plan => plan.groupAddress))].map(async address => {
      const record = await this.catalog.get(address);
      if (record) for (const [index, leg] of record.legAddresses.entries()) { const label = record.outcomeLabels[index]?.trim(); if (label) outcomeLabels.set(leg, label); }
      return [address, record?.name.trim() || null] as const;
    })));
    const records = await this.db.manualBasket.findMany({ where: { wallet, id: { in: page.map(plan => plan.id) } } });
    const byId = new Map(records.map(record => [record.id, record]));
    const nowUnix = Math.floor(Date.now() / 1000);
    const baskets = await Promise.all(page.map(async (plan): Promise<PortfolioBasket> => {
      const record = byId.get(plan.id);
      if (record) {
        try {
          const basket = JSON.parse(record.state) as ManualBasket;
          if (basket.id === plan.id && basket.wallet === wallet && supportedOutcomeCount(basket.legs.length)) {
            return { id: plan.id, groupAddress: plan.groupAddress, budgetMicro: plan.budgetMicro, ...(plan.strategy === "yes" ? { strategy: "yes" as const } : {}),
              groupName: groupNames.get(plan.groupAddress) ?? null, createdAtUnix: Math.floor(plan.createdAt.getTime() / 1000),
              legLabels: basket.legs.map(leg => outcomeLabels.get(leg.address) ?? null),
              version: record.version, basket, status: manualBasketStatus(basket), sale: await this.sale(wallet, plan, basket, nowUnix, browserScope) };
          }
        } catch { /* Preserve the plan when its workflow state is unavailable. */ }
      }
      return { id: plan.id, groupAddress: plan.groupAddress, budgetMicro: plan.budgetMicro, ...(plan.strategy === "yes" ? { strategy: "yes" as const } : {}),
        groupName: groupNames.get(plan.groupAddress) ?? null, createdAtUnix: Math.floor(plan.createdAt.getTime() / 1000),
        version: null, basket: null, status: "unavailable" };
    }));
    return { baskets, nextBasketCursor: plans.length > BASKET_PAGE ? page.at(-1)!.id : null };
  }

  /** A complete, untouched basket is the only kind the portfolio offers to sell whole, so only that is priced here. */
  private async sale(wallet: string, plan: { id: string; groupAddress: string; strategy: string; legs: string; targetLeg: number | null }, basket: ManualBasket, nowUnix: number, browserScope?: string) {
    if (basket.stopped || plan.targetLeg !== null || manualBasketStatus(basket) !== "complete") return null;
    try {
      const legs = JSON.parse(plan.legs) as { market: string; mint: string }[];
      return await basketSaleQuote({ ledger: this.ledger, wallet, basketId: plan.id, strategy: plan.strategy === "yes" ? "yes" : "no", browserScope, legs, snapshot: this.saleSnapshot(plan.groupAddress), nowUnix });
    } catch { return null; }
  }

  private async position(client: ReturnType<typeof openReadClient>["client"], wallet: string, row: DirectoryRow, liveReads: boolean, browserScope?: string): Promise<PortfolioPosition> {
    const market = new PublicKey(row.market), owner = new PublicKey(wallet);
    const yes = client.yesMint(market).toBase58(), no = client.noMint(market).toBase58();
    const [ledger, latestClaim, reservation] = await Promise.all([
      this.ledger.read(wallet, row.market, browserScope).catch(() => null),
      this.db.trackedClaimAttempt.findFirst({
        where: { wallet, market: row.market, browserScope }, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { id: true, signature: true, state: true, finalizedSlot: true },
      }),
      this.db.manualExecutionReservation.findUnique({ where: { wallet_market: { wallet, market: row.market } }, select: { attemptId: true } }),
    ]);
    let observed: ObservedHolding[] = [];
    let lifecycle: PortfolioPosition["lifecycle"] = "data_unavailable";
    let settlementStatus: PortfolioPosition["settlementStatus"] = "data_unavailable";
    let claimable: PortfolioAmount | null = null;
    let blockers: string[] = [];
    let observedAtUnix: number | null = null;
    if (!liveReads) blockers = ["observation_unavailable"];
    else try {
      const started = Math.floor(Date.now() / 1000);
      if (row.group && validLegIndex(row.legIndex, MAX_OUTCOMES)) {
        const state = await readSettlementMonitoringSnapshot({
          client, network: this.network, wallet: owner, market, group: new PublicKey(row.group), legIndex: row.legIndex,
        });
        const snapshot = state.snapshot;
        if (latestClaim?.state === "reconciled" && latestClaim.finalizedSlot &&
            ledger?.activity.some(receipt => receipt.signature === latestClaim.signature && receipt.claim)) {
          snapshot.claim = { kind: "reconciled", signature: latestClaim.signature, slot: BigInt(latestClaim.finalizedSlot) };
        } else if (latestClaim && OPEN_ATTEMPT_STATES.includes(latestClaim.state)) {
          snapshot.claim = { kind: "unknown", signature: latestClaim.signature };
        }
        const now = Math.floor(Date.now() / 1000);
        const view = classifySettlement(snapshot, now, SETTLEMENT_MAX_AGE_SECONDS);
        lifecycle = settlementLifecycle(snapshot, state.endUnix, now);
        settlementStatus = view.status;
        blockers = state.claimBlockers;
        claimable = blockers.length || reservation ? null : wire(view.estimatedClaim);
        observedAtUnix = snapshot.observedAtUnix;
        if (view.status !== "stale") {
          observed = [{ mint: yes, quantity: snapshot.yesBalance! }, { mint: no, quantity: snapshot.noBalance! }]
            .map(entry => ({ ...entry, slot: snapshot.minContextSlot.toString() }));
        }
      } else {
        observed = await readWalletOutcomeBalances({ client, network: this.network, wallet: owner, market });
        observedAtUnix = started;
      }
    } catch { blockers = ["observation_unavailable"]; }
    if (reservation) blockers = [...blockers, "execution_reservation"];
    if (observedAtUnix !== null && Math.floor(Date.now() / 1000) - observedAtUnix > SETTLEMENT_MAX_AGE_SECONDS) observed = [];
    const matches = ledger ? reconcileHoldings(ledger, observed, ledger.throughSlot) : [];
    const holdings = ([["yes", yes], ["no", no]] as const).map(([side, mint]): PortfolioHolding => {
      const balance = observed.find(entry => entry.mint === mint);
      const match = matches.find(entry => entry.mint === mint);
      return {
        side, mint, slot: balance?.slot ?? null, status: match?.status ?? (balance ? "untracked_balance" : "unavailable"),
        quantity: match?.status === "unavailable" ? null : wire(balance?.quantity), remainingCost: wire(match?.remainingCost),
        attribution: match?.status === "matched" && ledger ? attributedLots(ledger, mint) : null,
      };
    });
    return {
      market: row.market, group: row.group, legIndex: row.legIndex, label: row.label, groupName: row.groupName, sources: row.sources,
      lifecycle, settlementStatus, observedAtUnix, claimable, claimBlockers: blockers,
      latestClaim: latestClaim ? { id: latestClaim.id, signature: latestClaim.signature, state: latestClaim.state } : null,
      holdings, ...recordedDispositions(ledger, holdings.every(holding => holding.status === "matched")),
      liquidationValue: null, ledgerCoverage: "provided_receipts_only", receipts: ledger?.receiptCount ?? null, ledgerIssues: ledger?.issues.length ?? null,
    };
  }
}
