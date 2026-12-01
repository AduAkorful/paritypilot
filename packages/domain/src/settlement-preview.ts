import { allocateFullMarketClaim, type FifoAllocation } from "./fifo.js";
import { reconcileHoldings, type LedgerProjection } from "./ledger.js";
import { classifySettlement, type SettlementSnapshot } from "./settlement.js";
import type { TokenAmount } from "./types.js";

export const SETTLEMENT_MAX_AGE_SECONDS = 15;
export type PreviewAllocation = {
  side: "yes" | "no"; lotId: string; basketId: string | null; quantity: TokenAmount;
  estimatedProceeds: TokenAmount; allocatedCost: TokenAmount | null;
  estimatedCollateralResult: TokenAmount | null;
};

/** Hypothetical full-market disposal only: does not mutate lots or establish realized P&L. */
export function previewSettlementAllocation(input: {
  snapshot: SettlementSnapshot; yesMint: string; noMint: string;
  projection: LedgerProjection; throughSlot: bigint; claimBlockers: readonly string[];
  executionUnresolved: boolean;
}, nowUnix: number) {
  const { snapshot, projection } = input;
  const view = classifySettlement(snapshot, nowUnix, SETTLEMENT_MAX_AGE_SECONDS);
  const observations = [
    { mint: input.yesMint, quantity: snapshot.yesBalance },
    { mint: input.noMint, quantity: snapshot.noBalance },
  ].flatMap(o => o.quantity ? [{ mint: o.mint, quantity: o.quantity, slot: snapshot.minContextSlot.toString() }] : []);
  const holdings = reconcileHoldings(projection, observations, input.throughSlot);
  let reason: string | null = null;
  if (view.status !== "claim_candidate") reason = view.status;
  else if (!input.yesMint || !input.noMint || input.yesMint === input.noMint) reason = "invalid_mints";
  else if (input.claimBlockers.length) reason = "unsupported_token_accounts";
  else if (input.executionUnresolved) reason = "execution_unresolved";
  else if (projection.issues.length) reason = "history_gap";
  else if (holdings.length !== 2 || holdings.some(h => h.status !== "matched")) reason = "balances_not_reconciled";
  const allocations: PreviewAllocation[] = [];
  if (reason === null && snapshot.yesBalance && snapshot.noBalance && snapshot.leg?.winningSide && view.estimatedClaim) {
    const result = allocateFullMarketClaim({
      yesMint: input.yesMint, noMint: input.noMint,
      yesBalance: { ...snapshot.yesBalance, symbol: "OUTCOME" }, noBalance: { ...snapshot.noBalance, symbol: "OUTCOME" },
      yesLots: projection.lots.filter(l => l.mint === input.yesMint), noLots: projection.lots.filter(l => l.mint === input.noMint),
      winningSide: snapshot.leg.winningSide, collateralReceived: view.estimatedClaim,
    });
    const append = (side: "yes" | "no", rows: FifoAllocation[]) => allocations.push(...rows.map(a => ({ side, lotId: a.lotId, basketId: a.basketId, quantity: a.quantity, estimatedProceeds: a.proceeds, allocatedCost: a.allocatedCost, estimatedCollateralResult: a.collateralResult })));
    append("yes", result.yes.allocations); append("no", result.no.allocations);
  }
  return {
    view, holdings,
    preview: {
      status: reason === null ? "available" : "unavailable", reason,
      estimatedCollateral: reason === null ? view.estimatedClaim : null,
      allocations: allocations.slice(0, 100), allocationCount: allocations.length, truncated: allocations.length > 100,
      historyIncomplete: true, coverage: "provided_receipts_only", hypothetical: true,
    },
  };
}

export function settlementLifecycle(snapshot: SettlementSnapshot, endUnix: string, nowUnix: number) {
  const status = classifySettlement(snapshot, nowUnix, SETTLEMENT_MAX_AGE_SECONDS).status;
  if (["data_unavailable", "stale", "inconsistent"].includes(status) || !/^\d+$/.test(endUnix)) return status === "stale" ? "stale" : "data_unavailable";
  if (snapshot.group?.kind === "cancelled") return "cancelled";
  if (snapshot.group?.kind === "normal") return "resolved";
  return BigInt(endUnix) <= BigInt(nowUnix) ? "resolution_pending" : "active";
}
