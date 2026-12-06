import { allocateFifo, allocateFullMarketClaim, type AccountingLot, type FifoAllocation } from "./fifo.js";
import type { TokenAmount } from "./types.js";
import { musdc } from "./surplus.js";

export type ReceiptBalance = { account: string; mint: string; decimals: 6; preMicro: string; postMicro: string };
export type WalletReceipt = {
  cluster: "devnet"; programId: string; collateralMint: string; market: string;
  signature: string; wallet: string; slot: string; transactionIndex: number;
  finality: "finalized"; outcome: "success" | "failed";
  /** Only the fee actually charged to this wallet, not the full transaction fee paid by someone else. */
  walletFeeLamports: string;
  protocolFeeMicro?: string;
  balances: ReceiptBalance[];
  trade: {
    kind: "buy" | "sell"; mint: string; quantityMicro: string; collateralMicro: string;
    /** Opposite-side tokens left over when a holding was swapped and redeemed as pairs instead of sold. They cost nothing more. */
    pairRemainder?: { mint: string; quantityMicro: string };
  } | null;
  claim?: { yesMint: string; noMint: string; winningSide: "yes" | "no"; yesBurnMicro: string; noBurnMicro: string; collateralMicro: string };
};
export type LedgerAllocation = Omit<FifoAllocation, "proceeds"> & { proceeds: TokenAmount | null };
export type LedgerProjection = {
  lots: AccountingLot[];
  activity: Array<WalletReceipt & { basketId: string | null; allocations: LedgerAllocation[]; accounting: "supported_swap" | "supported_claim" | "untracked" }>;
  issues: string[];
  walletFeeLamports: bigint;
};

/** Replays a supplied history, not a claim that wallet history is complete or balances are current. */
export type ReceiptAttribution = { signature: string; basketId: string; mint: string };

export function projectWalletLedger(receipts: readonly WalletReceipt[], wallet: string, collateralMint: string, attributions: readonly ReceiptAttribution[] = []): LedgerProjection {
  const attributionKey=(signature:string,mint:string)=>`${signature}:${mint}`;
  const attributed = new Map(attributions.map(a => [attributionKey(a.signature,a.mint), a]));
  if (attributed.size !== attributions.length || attributions.some(a => !a.basketId || !receipts.some(r => r.signature === a.signature && r.outcome === "success" && r.trade?.kind === "buy" && r.trade.mint === a.mint))) throw new Error("Invalid receipt attribution");
  const sorted = [...receipts].sort((a, b) => BigInt(a.slot) < BigInt(b.slot) ? -1 : BigInt(a.slot) > BigInt(b.slot) ? 1 : a.transactionIndex - b.transactionIndex);
  const seen = new Set<string>(), transactionMarkets = new Set<string>(), feeSignatures = new Set<string>(), accounts = new Map<string, { mint: string; balance: bigint }>();
  const uncertainMints = new Set<string>();
  let lots: AccountingLot[] = [], sequence = 0n, fees = 0n;
  const activity: LedgerProjection["activity"] = [], issues: string[] = [];
  const micro = (s: string) => { if (!/^\d+$/.test(s)) throw new Error("Invalid receipt amount"); return BigInt(s); };
  const addLot = (mint: string, amount: bigint, cost: bigint | null, id: string, basketId: string | null = null) => {
    if (amount) lots.push({ id, basketId, mint, sequence: sequence++, quantity: { amount, decimals: 6, symbol: "OUTCOME" }, remainingCost: cost === null || uncertainMints.has(mint) ? null : musdc(cost) });
  };
  // Opening balances precede observed acquisitions. Their acquisition time and cost are unknown.
  for (const receipt of sorted) for (const row of receipt.balances) {
    const key = row.account;
    if (!accounts.has(key)) {
      accounts.set(key, { mint: row.mint, balance: micro(row.preMicro) });
      if (row.mint !== collateralMint && micro(row.preMicro) > 0n) { uncertainMints.add(row.mint); addLot(row.mint, micro(row.preMicro), null, `opening:${key}`); }
    }
  }
  for (const receipt of sorted) {
    if (receipt.cluster !== "devnet" || !receipt.programId || !receipt.market || receipt.collateralMint !== collateralMint || !receipt.signature || receipt.wallet !== wallet || receipt.finality !== "finalized" || !/^\d+$/.test(receipt.slot) || !Number.isSafeInteger(receipt.transactionIndex) || receipt.transactionIndex < 0) throw new Error("Invalid receipt identity or order");
    const receiptKey=`${receipt.signature}:${receipt.market}`;
    const positionKey=`${BigInt(receipt.slot)}:${receipt.transactionIndex}:${receipt.market}`;
    if (seen.has(receiptKey)||transactionMarkets.has(positionKey)) throw new Error("Duplicate receipt effect");
    seen.add(receiptKey);
    transactionMarkets.add(positionKey);
    if(!feeSignatures.has(receipt.signature))fees+=micro(receipt.walletFeeLamports);
    feeSignatures.add(receipt.signature);
    const deltas = new Map<string, bigint>();
    const rowAccounts = new Set<string>();
    for (const row of receipt.balances) {
      if (rowAccounts.has(row.account) || row.decimals !== 6 || !row.account || !row.mint) throw new Error("Invalid balance rows");
      rowAccounts.add(row.account);
      const previous = accounts.get(row.account)!;
      const pre = micro(row.preMicro), post = micro(row.postMicro);
      // Collateral is shared across markets. Only the per-receipt delta belongs to this market ledger.
      if (previous.mint !== row.mint || (row.mint !== collateralMint && previous.balance !== pre)) issues.push(`History gap before ${receipt.signature} for ${row.mint}`);
      accounts.set(row.account, { mint: row.mint, balance: post });
      deltas.set(row.mint, (deltas.get(row.mint) ?? 0n) + post - pre);
    }
    if (!["success", "failed"].includes(receipt.outcome)) throw new Error("Invalid receipt outcome");
    if (receipt.outcome === "failed") {
      if (receipt.trade || receipt.claim || receipt.balances.some(r => r.preMicro !== r.postMicro)) throw new Error("Failed receipt has token changes");
      activity.push({ ...receipt, basketId: null, allocations: [], accounting: "untracked" }); continue;
    }
    if (receipt.claim) {
      const { yesMint, noMint, winningSide, yesBurnMicro, noBurnMicro, collateralMicro } = receipt.claim;
      const yes = micro(yesBurnMicro), no = micro(noBurnMicro), payout = micro(collateralMicro);
      if (receipt.trade || !yesMint || !noMint || new Set([yesMint, noMint, collateralMint]).size !== 3 ||
        !["yes", "no"].includes(winningSide) || payout <= 0n || payout !== (winningSide === "yes" ? yes : no) ||
        (deltas.get(yesMint) ?? 0n) !== -yes || (deltas.get(noMint) ?? 0n) !== -no || deltas.get(collateralMint) !== payout ||
        receipt.balances.some(row => (row.mint === yesMint || row.mint === noMint) && micro(row.postMicro) !== 0n) ||
        [...deltas].some(([mint, delta]) => delta !== 0n && ![yesMint, noMint, collateralMint].includes(mint))) {
        throw new Error("Claim does not reconcile to receipt deltas");
      }
      const yesLots = lots.filter(l => l.mint === yesMint), noLots = lots.filter(l => l.mint === noMint);
      if (yesLots.reduce((sum, lot) => sum + lot.quantity.amount, 0n) !== yes ||
          noLots.reduce((sum, lot) => sum + lot.quantity.amount, 0n) !== no) {
        issues.push(`Incomplete claim history for ${receipt.signature}`);
        activity.push({ ...receipt, basketId: null, allocations: [], accounting: "supported_claim" });
        continue;
      }
      const result = allocateFullMarketClaim({
        yesMint, noMint, yesBalance: { amount: yes, decimals: 6, symbol: "OUTCOME" },
        noBalance: { amount: no, decimals: 6, symbol: "OUTCOME" }, yesLots, noLots, winningSide, collateralReceived: musdc(payout),
      });
      lots = lots.filter(l => l.mint !== yesMint && l.mint !== noMint);
      activity.push({ ...receipt, basketId: null, allocations: [...result.yes.allocations, ...result.no.allocations], accounting: "supported_claim" });
      continue;
    }
    const trade = receipt.trade;
    if (trade) {
      const q = micro(trade.quantityMicro), collateral = micro(trade.collateralMicro);
      if (q <= 0n || collateral <= 0n || trade.mint === collateralMint || deltas.get(trade.mint) !== (trade.kind === "buy" ? q : -q) || deltas.get(collateralMint) !== (trade.kind === "buy" ? -collateral : collateral) || [...deltas].some(([mint, delta]) => delta !== 0n && mint !== trade.mint && mint !== collateralMint &&
        !(trade.kind === "sell" && trade.pairRemainder?.mint === mint && trade.pairRemainder.mint !== trade.mint && delta === micro(trade.pairRemainder.quantityMicro))) ||
        (trade.pairRemainder !== undefined && (trade.kind !== "sell" || deltas.get(trade.pairRemainder.mint) !== micro(trade.pairRemainder.quantityMicro) || micro(trade.pairRemainder.quantityMicro) <= 0n))) throw new Error("Trade does not reconcile to receipt deltas");
    }
    const allocations: LedgerAllocation[] = [];
    for (const [mint, delta] of deltas) {
      if (mint === collateralMint || delta === 0n) continue;
      if (delta > 0n) addLot(mint, delta, trade?.kind === "buy" ? micro(trade.collateralMicro) : trade?.pairRemainder?.mint === mint ? 0n : null, `${receipt.signature}:${mint}`, trade?.kind === "buy" ? attributed.get(attributionKey(receipt.signature,mint))?.basketId ?? null : null);
      else {
        const selected = lots.filter(l => l.mint === mint);
        if (selected.reduce((s, l) => s + l.quantity.amount, 0n) < -delta) { issues.push(`Insufficient history for ${mint}`); continue; }
        const result = allocateFifo(selected, mint, { amount: -delta, decimals: 6, symbol: "OUTCOME" }, musdc(trade?.kind === "sell" ? micro(trade.collateralMicro) : 0n));
        allocations.push(...result.allocations.map(a => trade?.kind === "sell" ? a : { ...a, proceeds: null, collateralResult: null }));
        lots = [...lots.filter(l => l.mint !== mint), ...result.remainingLots];
      }
    }
    activity.push({ ...receipt, basketId: trade?.kind === "buy" ? attributed.get(attributionKey(receipt.signature,trade.mint))?.basketId ?? null : null, allocations, accounting: trade ? "supported_swap" : "untracked" });
  }
  // Missing history invalidates cost and disposition results rather than manufacturing profits.
  if (issues.length) return { lots: [], activity: activity.map(a => ({ ...a, allocations: [] })), issues, walletFeeLamports: fees };
  return { lots, activity, issues, walletFeeLamports: fees };
}

export type ObservedHolding = { mint: string; slot: string; quantity: TokenAmount };
export function reconcileHoldings(projection: LedgerProjection, observations: readonly ObservedHolding[], throughSlot: bigint) {
  return observations.map(observed => {
    if (!/^\d+$/.test(observed.slot) || BigInt(observed.slot) < throughSlot || observed.quantity.decimals !== 6 || observed.quantity.amount < 0n) return { mint: observed.mint, observedSlot: observed.slot, status: "unavailable" as const, quantity: null, remainingCost: null };
    const lots = projection.lots.filter(l => l.mint === observed.mint);
    const matches = projection.issues.length === 0 && lots.reduce((sum, l) => sum + l.quantity.amount, 0n) === observed.quantity.amount;
    const known = matches && lots.every(l => l.remainingCost !== null);
    return { mint: observed.mint, observedSlot: observed.slot, status: matches ? "matched" as const : "untracked_balance" as const, quantity: observed.quantity, remainingCost: known ? musdc(lots.reduce((sum, l) => sum + l.remainingCost!.amount, 0n)) : null };
  });
}
