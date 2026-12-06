import type { PrismaClient } from "@prisma/client";
import { PublicKey } from "@solana/web3.js";
import { emptyHistoryProgress, openReadClient, readWalletHistoryPage, readWalletReceipt, type HistoryProgress, type NetworkConfig } from "@paritypilot/protocol";
import { PortfolioLedger } from "./service.js";
import { createSkippingDuplicates } from "../db.js";

export class WalletPortfolioService {
  constructor(private readonly db: PrismaClient, private readonly network: NetworkConfig, private readonly reads = { open: openReadClient, page: readWalletHistoryPage, receipt: readWalletReceipt }) {}
  async readBatch(walletText: string, marketText: string, mode: "older" | "recent", browserScope?: string) {
    const observedAtUnix = Math.floor(Date.now() / 1000);
    const wallet = new PublicKey(walletText), market = new PublicKey(marketText);
    const { client } = this.reads.open(this.network);
    const identity = { wallet: walletText, market: marketText };
    const stored = await this.db.walletHistoryProgress.findUnique({ where: { wallet_market: identity } });
    const state = stored ? JSON.parse(stored.state) as HistoryProgress : emptyHistoryProgress();
    const page = await this.reads.page({ client, network: this.network, wallet, market, mode, state });
    if (!stored) await createSkippingDuplicates(row => this.db.walletHistoryProgress.create(row), [{ ...identity, state: JSON.stringify(emptyHistoryProgress()) }]);
    const ledger = new PortfolioLedger(this.db, this.network.collateralMint);
    const unresolved: string[] = [];
    for (const signature of page.signatures) {
      try {
        const receipt = await this.reads.receipt({ client, network: this.network, wallet, market, signature });
        if (!receipt) { unresolved.push(signature); continue; }
        await ledger.ingestVerified(receipt);
      } catch { unresolved.push(signature); }
    }
    if (unresolved.length === 0) {
      const changed = await this.db.walletHistoryProgress.updateMany({ where: { ...identity, version: stored?.version ?? 0 }, data: { state: JSON.stringify(page.state), version: { increment: 1 } } });
      if (changed.count !== 1) throw new Error("History changed in another request; retry this batch.");
    }
    const projection = await ledger.read(walletText, marketText, browserScope);
    // These observations can predate receipts ingested above. Such values remain unavailable.
    const holdings = await ledger.holdings(walletText, marketText, page.observations);
    return {
      observedAtUnix, wallet: walletText, market: marketText, coverage: "selected_market_partial_history", historyIncomplete: true,
      sourceChecked: page.source, signaturesChecked: page.signatures.length,
      knownSourcesExhausted: unresolved.length === 0 && page.knownSourcesExhausted,
      sourcesTruncated: page.sourcesTruncated, unresolved,
      receiptCount: projection.receiptCount, holdings,
      issues: projection.issues,
      walletFeeLamports: projection.walletFeeLamports,
      activity: projection.activity.slice(-50).reverse(), activityTruncated: projection.activity.length > 50,
      liquidationValue: null,
    };
  }
}
