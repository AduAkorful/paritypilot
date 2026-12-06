import { openDatabase } from "../db.js";
import type { WalletReceipt } from "@paritypilot/domain";
import { PortfolioLedger } from "./service.js";
export async function persistVerifiedReceipt(receipt: WalletReceipt, collateralMint: string) {
  const db = openDatabase();
  try {
    const ledger = new PortfolioLedger(db, collateralMint);
    const ingestion = await ledger.ingestVerified(receipt);
    return { ingestion, receipt, projection: await ledger.read(receipt.wallet, receipt.market) };
  } finally { await db.$disconnect(); }
}
