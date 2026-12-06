import type { HostedPreparation, TrackedBasketPlan, TrackedExecutionAttempt } from "@prisma/client";
import { projectWalletLedger, receiptMatchesManualPurchase, validTrackingBudget, type ActivityCategory, type WalletReceipt } from "@paritypilot/domain";

type SettledBasket = TrackedBasketPlan & { attempts: TrackedExecutionAttempt[] };
type ConversionRow = {
  budgetMicro: string; category: ActivityCategory; preparations: number; firstSwaps: number; completedBaskets: number;
  completedSpendMicro: bigint; realizedBaskets: number; realizedCollateralMicro: bigint | null; walletFeeLamports: bigint; sharedWalletFeeLamports: bigint;
};

export function receiptKey(wallet: string, market: string, signature: string) {
  return `${wallet}:${market}:${signature}`;
}

export function conversionReport(input: {
  preparations: HostedPreparation[]; plans: Map<string, Pick<TrackedBasketPlan, "id" | "wallet" | "groupAddress" | "budgetMicro">>;
  completed: SettledBasket[]; attempts: TrackedExecutionAttempt[]; verified: WalletReceipt[];
  evidence: Map<string, WalletReceipt>; categories: Map<string, ActivityCategory>; collateralMint: string; truncated: boolean;
}) {
  const rows = new Map<string, ConversionRow & { feeSignatures: Set<string> }>();
  const completed = new Set(input.completed.map(plan => plan.id));
  const countedBaskets = new Set<string>();
  const attempts = new Map(input.attempts.map(attempt => [attempt.id, attempt]));
  const completedEntries: Array<{ basketId: string; row: ConversionRow & { feeSignatures: Set<string> } }> = [];
  const recordFee = (row: ConversionRow & { feeSignatures: Set<string> }, receipt: WalletReceipt, shared = false) => {
    if (row.feeSignatures.has(receipt.signature)) return;
    row.feeSignatures.add(receipt.signature);
    if (shared) row.sharedWalletFeeLamports += BigInt(receipt.walletFeeLamports);
    else row.walletFeeLamports += BigInt(receipt.walletFeeLamports);
  };
  let missingPlan = 0, matched = 0;

  for (const preparation of input.preparations) {
    const plan = preparation.basketId ? input.plans.get(preparation.basketId) : undefined;
    if (!plan || plan.wallet !== preparation.wallet || plan.groupAddress !== preparation.groupAddress || !validTrackingBudget(plan.budgetMicro)) {
      missingPlan++;
      continue;
    }
    const category = input.categories.get(plan.wallet) ?? "unclassified";
    const key = `${plan.budgetMicro}:${category}`;
    const row = rows.get(key) ?? { budgetMicro: plan.budgetMicro, category, preparations: 0, firstSwaps: 0,
      completedBaskets: 0, completedSpendMicro: 0n, realizedBaskets: 0, realizedCollateralMicro: null,
      walletFeeLamports: 0n, sharedWalletFeeLamports: 0n, feeSignatures: new Set<string>() };
    rows.set(key, row);
    row.preparations++;
    const attempt = attempts.get(preparation.id);
    if (!attempt || attempt.kind !== "buy" || attempt.leg !== 0 || attempt.wallet !== plan.wallet ||
        attempt.market !== preparation.market || attempt.basketId !== plan.id || attempt.messageHash !== preparation.messageHash ||
        attempt.createdAt < preparation.createdAt || attempt.createdAt >= preparation.expiresAt) continue;
    const receipt = input.evidence.get(receiptKey(attempt.wallet, attempt.market, attempt.signature));
    if (!receipt || !receiptMatchesManualPurchase(receipt, attempt)) continue;
    matched++;
    row.firstSwaps++;
    if (!completed.has(plan.id) || countedBaskets.has(plan.id)) continue;
    countedBaskets.add(plan.id);
    row.completedBaskets++;
    completedEntries.push({ basketId: plan.id, row });
  }

  const byMarket = new Map<string, WalletReceipt[]>();
  const buysByBasket = new Map<string, TrackedExecutionAttempt[]>();
  const buysByMarket = new Map<string, TrackedExecutionAttempt[]>();
  for (const receipt of input.verified) {
    const key = receiptKey(receipt.wallet, receipt.market, "");
    const receipts = byMarket.get(key) ?? [];
    receipts.push(receipt);
    byMarket.set(key, receipts);
  }
  for (const attempt of input.attempts) {
    const receipt = input.evidence.get(receiptKey(attempt.wallet, attempt.market, attempt.signature));
    if (attempt.kind !== "buy" || !receipt || !receiptMatchesManualPurchase(receipt, attempt)) continue;
    const basketBuys = buysByBasket.get(attempt.basketId) ?? [];
    basketBuys.push(attempt);
    buysByBasket.set(attempt.basketId, basketBuys);
    const key = receiptKey(attempt.wallet, attempt.market, "");
    const marketBuys = buysByMarket.get(key) ?? [];
    marketBuys.push(attempt);
    buysByMarket.set(key, marketBuys);
  }
  const projections = new Map<string, ReturnType<typeof projectWalletLedger> | null>();
  for (const { basketId, row } of completedEntries) {
    const buys = buysByBasket.get(basketId) ?? [];
    let realized = 0n, settledLegs = 0;
    for (const buy of buys) {
      const purchase = input.evidence.get(receiptKey(buy.wallet, buy.market, buy.signature))!;
      row.completedSpendMicro += BigInt(purchase.trade!.collateralMicro);
      recordFee(row, purchase);
      if (input.truncated) continue;
      const key = receiptKey(buy.wallet, buy.market, "");
      if (!projections.has(key)) {
        const bindings = (buysByMarket.get(key) ?? []).map(({ signature, basketId, mint }) => ({ signature, basketId, mint }));
        try { projections.set(key, projectWalletLedger(byMarket.get(key) ?? [], buy.wallet, input.collateralMint, bindings)); }
        catch { projections.set(key, null); }
      }
      const projection = projections.get(key);
      if (!projection || projection.issues.length || projection.lots.some(lot => lot.basketId === basketId)) continue;
      const dispositions = projection.activity.flatMap(receipt => receipt.allocations
        .filter(allocation => allocation.basketId === basketId)
        .map(allocation => ({ receipt, result: allocation.collateralResult?.amount ?? null })));
      if (!dispositions.length || dispositions.some(item => item.result === null)) continue;
      settledLegs++;
      for (const disposition of dispositions) {
        realized += disposition.result!;
        recordFee(row, disposition.receipt, disposition.receipt.allocations.some(allocation => allocation.basketId !== basketId));
      }
    }
    if (buys.length > 0 && settledLegs === buys.length) {
      row.realizedBaskets++;
      row.realizedCollateralMicro = (row.realizedCollateralMicro ?? 0n) + realized;
    }
  }

  return { rows: [...rows.values()].map(({ feeSignatures: _signatures, ...row }) => row)
    .sort((a, b) => Number(BigInt(a.budgetMicro) - BigInt(b.budgetMicro)) || a.category.localeCompare(b.category)),
    missingPlan, matched };
}
