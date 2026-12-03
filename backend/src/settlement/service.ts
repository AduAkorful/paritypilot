import { OPEN_ATTEMPT_STATES } from "../execution/send-state.js";
import type { PrismaClient } from "@prisma/client";
import { PublicKey } from "@solana/web3.js";
import { previewSettlementAllocation, settlementLifecycle, SETTLEMENT_MAX_AGE_SECONDS, type WalletSettlement } from "@paritypilot/domain";
import { assertDevnetSendAllowed, openReadClient, readSettlementMonitoringSnapshot, type NetworkConfig } from "@paritypilot/protocol";
import { publishNotification } from "../notifications/service.js";
import { PortfolioLedger } from "../portfolio/service.js";

const chain = { open: openReadClient, read: readSettlementMonitoringSnapshot };
export class WalletSettlementService {
  constructor(private readonly db: PrismaClient, private readonly network: NetworkConfig, private readonly reads = chain, private readonly now: () => number = () => Math.floor(Date.now() / 1000), private readonly localClaims = false) { assertDevnetSendAllowed(network); }
  async read(wallet: string, group: string, market: string, legIndex: 0 | 1 | 2, browserScope?: string): Promise<WalletSettlement<bigint>> {
    const requestedAtUnix = this.now();
    let observed;
    try {
      const { client } = this.reads.open(this.network, 3_000);
      observed = await this.reads.read({ client, network: this.network, wallet: new PublicKey(wallet), group: new PublicKey(group), market: new PublicKey(market), legIndex });
      if (observed.wallet !== wallet || observed.group !== group || observed.market !== market || observed.legIndex !== legIndex || observed.commitment !== "finalized") throw new Error("Settlement observation identity mismatch");
    } catch {
      return { wallet, group, market, legIndex, requestedAtUnix, observedAtUnix: null, status: "data_unavailable", lifecycle: "data_unavailable", claimEnabled: false, claimBlockers: ["settlement_read_unavailable", "claim_execution_unvalidated"], snapshot: null, preview: null, claimHistory: "not_verified" };
    }
    const [projection, reservation, claim] = await Promise.all([
      new PortfolioLedger(this.db, this.network.collateralMint).read(wallet, market, browserScope),
      this.db.manualExecutionReservation.findUnique({ where: { wallet_market: { wallet, market } } }),
      this.db.trackedClaimAttempt.findFirst({ where: { wallet, market, group, legIndex, browserScope }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] }),
    ]);
    if (claim?.state === "reconciled" && claim.finalizedSlot) {
      observed.snapshot.claim = { kind: "reconciled", signature: claim.signature, slot: BigInt(claim.finalizedSlot) };
    } else if (claim && OPEN_ATTEMPT_STATES.includes(claim.state)) {
      observed.snapshot.claim = { kind: "unknown", signature: claim.signature };
    }
    const allocation = claim?.state === "reconciled" ? projection.activity.find(row => row.signature === claim.signature && row.claim) : undefined;
    const nowUnix = this.now();
    const result = previewSettlementAllocation({ snapshot: observed.snapshot, yesMint: observed.yesMint, noMint: observed.noMint, projection, throughSlot: projection.throughSlot, claimBlockers: observed.claimBlockers, executionUnresolved: reservation !== null }, nowUnix);
    if (result.view.status === "claim_candidate" && observed.claimBlockers.length === 0 && reservation === null) await publishNotification(this.db, { wallet: browserScope ? `browser:${browserScope}` : wallet, eventKey: `settlement:${market}:${observed.snapshot.leg?.winningSide}`, kind: "settlement_candidate", severity: "warning", title: "Winning tokens observed", message: this.localClaims ? "A finalized market has winning tokens in this wallet." : "A finalized market has winning tokens in this wallet. Claim submission is unavailable in this environment.", href: `/settle?group=${group}&market=${market}&leg=${legIndex}` });
    return {
      wallet, group, market, legIndex, requestedAtUnix, observedAtUnix: observed.snapshot.observedAtUnix,
      validUntilUnix: observed.snapshot.observedAtUnix + SETTLEMENT_MAX_AGE_SECONDS,
      authority: observed.authority, endUnix: observed.endUnix, commitment: observed.commitment,
      yesMint: observed.yesMint, noMint: observed.noMint, accounts: observed.accounts,
      snapshot: observed.snapshot, status: result.view.status, lifecycle: settlementLifecycle(observed.snapshot, observed.endUnix, nowUnix),
      estimatedClaim: result.view.estimatedClaim, holdings: result.holdings, preview: result.preview,
      claimEnabled: this.localClaims && observed.claimBlockers.length === 0 && reservation === null && result.view.status === "claim_candidate",
      claimBlockers: [...new Set([...(this.localClaims ? [] : ["claim_execution_unvalidated"]), ...observed.claimBlockers, ...(reservation ? ["execution_reservation"] : []), ...(result.view.status !== "claim_candidate" ? [result.view.status] : [])])],
      ledgerIssues: projection.issues, historyIncomplete: true,
      walletFeeLamports: projection.walletFeeLamports,
      claimHistory: claim ? "recorded" : "not_verified",
      ...(claim ? { claimAttempt: { id: claim.id, state: claim.state, signature: claim.signature, finalizedSlot: claim.finalizedSlot } } : {}),
      ...(allocation?.claim ? { claimReceipt: {
        signature: allocation.signature, slot: allocation.slot, claim: allocation.claim, walletFeeLamports: allocation.walletFeeLamports,
        allocations: allocation.allocations.slice(0, 100), allocationCount: allocation.allocations.length,
        truncated: allocation.allocations.length > 100, historyIncomplete: true,
      } } : {}),
    };
  }
}
