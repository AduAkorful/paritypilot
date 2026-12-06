import { PREDICT_PROGRAM_ID } from "@paritypilot/protocol/network";
import { createHash } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { calculateBasketExposure, reconcileHoldings, projectWalletLedger, type ObservedHolding, type WalletReceipt } from "@paritypilot/domain";
import { createSkippingDuplicates } from "../db.js";

type StoredReceipt = { wallet: string; market: string; signature: string; slot: string; transactionIndex: number; payload: string; payloadHash: string };
export function walletReceiptPayload(receipt: WalletReceipt) {
  return JSON.stringify({ ...receipt, protocolFeeMicro: undefined });
}

export function decodeStoredReceipt(row: StoredReceipt, collateralMint: string): WalletReceipt {
  if (createHash("sha256").update(row.payload).digest("hex") !== row.payloadHash) throw new Error("Receipt payload checksum mismatch");
  const receipt = JSON.parse(row.payload) as WalletReceipt;
  if (receipt.wallet !== row.wallet || receipt.signature !== row.signature || receipt.market !== row.market ||
      receipt.slot !== row.slot || receipt.transactionIndex !== row.transactionIndex || receipt.cluster !== "devnet" ||
      receipt.programId !== PREDICT_PROGRAM_ID || receipt.collateralMint !== collateralMint || receipt.finality !== "finalized") {
    throw new Error("Receipt identity mismatch");
  }
  return receipt;
}

/** Internal ingestion only. Never accept normalized receipt payloads from an HTTP client. */
export class PortfolioLedger {
  constructor(private readonly db: Pick<PrismaClient, "walletReceipt" | "trackedExecutionAttempt">, private readonly collateralMint: string) {}
  async ingestVerified(receipt: WalletReceipt): Promise<"inserted" | "duplicate"> {
    if (receipt.cluster !== "devnet" || receipt.programId !== PREDICT_PROGRAM_ID || receipt.collateralMint !== this.collateralMint) throw new Error("Receipt network identity mismatch");
    // Validate amounts/order and swap economics even on the internal trust boundary.
    projectWalletLedger([receipt], receipt.wallet, this.collateralMint);
    const payload = walletReceiptPayload(receipt);
    const protocolFeeMicro = receipt.trade && receipt.protocolFeeMicro !== undefined && /^\d+$/.test(receipt.protocolFeeMicro)
      ? receipt.protocolFeeMicro : null;
    const payloadHash = createHash("sha256").update(payload).digest("hex");
    const result = await createSkippingDuplicates(row => this.db.walletReceipt.create(row), [{ wallet: receipt.wallet, market: receipt.market, signature: receipt.signature, slot: receipt.slot, transactionIndex: receipt.transactionIndex, payload, payloadHash, protocolFeeMicro }]);
    if (result.count === 1) return "inserted";
    const existing = await this.db.walletReceipt.findUnique({ where: { wallet_market_signature: { wallet: receipt.wallet, market: receipt.market, signature: receipt.signature } } });
    if (!existing) throw new Error("Conflicting receipt evidence; accounting requires investigation");
    if (existing.payloadHash !== payloadHash) {
      if (createHash("sha256").update(existing.payload).digest("hex") !== existing.payloadHash) throw new Error("Invalid stored receipt checksum");
      const old = JSON.parse(existing.payload) as WalletReceipt;
      if (Boolean(old.claim) === Boolean(receipt.claim) || JSON.stringify({ ...old, claim: undefined }) !== JSON.stringify({ ...receipt, claim: undefined })) {
        throw new Error("Conflicting receipt evidence; accounting requires investigation");
      }
      if (receipt.claim) {
        const enriched = await this.db.walletReceipt.updateMany({ where: { wallet: receipt.wallet, market: receipt.market, signature: receipt.signature, payloadHash: existing.payloadHash }, data: { payload, payloadHash } });
        if (!enriched.count) throw new Error("Receipt enrichment raced with another update");
      }
    }
    if (protocolFeeMicro !== null) {
      if (existing.protocolFeeMicro !== null && existing.protocolFeeMicro !== protocolFeeMicro) throw new Error("Conflicting verified protocol fee evidence");
      await this.db.walletReceipt.updateMany({
        where: { market: receipt.market, wallet: receipt.wallet, signature: receipt.signature, protocolFeeMicro: null },
        data: { protocolFeeMicro },
      });
    }
    return "duplicate";
  }
  async holdings(wallet: string, market: string, observations: readonly ObservedHolding[]) {
    const projection = await this.read(wallet, market);
    return reconcileHoldings(projection, observations, projection.throughSlot);
  }
  async exposure(wallet: string, legs: [{ market: string; no: ObservedHolding }, { market: string; no: ObservedHolding }, { market: string; no: ObservedHolding }]) {
    const holdings = (await Promise.all(legs.map(l => this.holdings(wallet, l.market, [l.no])))).flat();
    const sameSlot = new Set(legs.map(l => l.no.slot)).size === 1;
    return calculateBasketExposure(legs.map((leg, index) => ({ market: leg.market, noTokens: sameSlot ? holdings[index]!.quantity : null, remainingCost: sameSlot ? holdings[index]!.remainingCost : null })) as Parameters<typeof calculateBasketExposure>[0]);
  }
  async read(wallet: string, market: string, browserScope?: string) {
    const rows = await this.db.walletReceipt.findMany({ where: { wallet, market } });
    const receipts = rows.map(row => decodeStoredReceipt(row, this.collateralMint));
    const bindings = await this.db.trackedExecutionAttempt.findMany({ where: { wallet, market, state: "reconciled", kind: "buy", ...(browserScope ? { plan: { browserScope } } : {}) } });
    const attributions = bindings.filter(a => rows.some(r => r.signature === a.signature)).map(a => {
      const row = rows.find(r => r.signature === a.signature)!;
      if (row.payloadHash !== a.receiptHash) throw new Error("Attribution receipt checksum mismatch");
      return { signature: a.signature, basketId: a.basketId, mint: a.mint };
    });
    return { coverage: "provided_receipts_only" as const, throughSlot: receipts.reduce((max, r) => BigInt(r.slot) > max ? BigInt(r.slot) : max, 0n), receiptCount: receipts.length, ...projectWalletLedger(receipts, wallet, this.collateralMint, attributions) };
  }
}
