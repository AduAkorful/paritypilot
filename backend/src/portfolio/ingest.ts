import { PrismaClient } from "@prisma/client";
import type { WalletReceipt } from "@paritypilot/domain";
import { PortfolioLedger } from "./service.js";
export async function persistVerifiedReceipt(receipt: WalletReceipt, collateralMint: string) {
  const db = new PrismaClient();
  try {
    const ledger = new PortfolioLedger(db, collateralMint);
    const ingestion = await ledger.ingestVerified(receipt);
    return { ingestion, receipt, projection: await ledger.read(receipt.wallet, receipt.market) };
  } finally { await db.$disconnect(); }
}
