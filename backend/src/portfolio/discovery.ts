import { supportedOutcomeCount } from "@paritypilot/domain";
import type { ApprovalStatus, WalletMarketDiscovery } from "@paritypilot/domain";
import type { PrismaClient } from "@prisma/client";
import { PublicKey } from "@solana/web3.js";
import { openReadClient, readWalletTokenInventory, type NetworkConfig } from "@paritypilot/protocol";
import type { CatalogService } from "../catalog/service.js";
export const PORTFOLIO_RPC_TIMEOUT_MS = 5_000;
const chain = { open: (network: NetworkConfig) => openReadClient(network, PORTFOLIO_RPC_TIMEOUT_MS), inventory: readWalletTokenInventory };
export class WalletMarketDirectory {
  constructor(private readonly db: PrismaClient, private readonly catalog: CatalogService, private readonly network: NetworkConfig, private readonly reads = chain) {}
  async discover(wallet: string, cursor = "", pageSize = 50, browserScope?: string): Promise<WalletMarketDiscovery> {
    const { client } = this.reads.open(this.network);
    const records = await this.catalog.list();
    const index = new Map<string, { market: string; group: string; legIndex: number; label: string; groupName: string; approvalStatus: ApprovalStatus; yesMint: string; noMint: string }>();
    for (const record of records.slice(0, 1000)) {
      const observed = record.observation;
      if (!observed || observed.programId !== this.network.programId || observed.groupAddress !== record.groupAddress || !supportedOutcomeCount(observed.legs.length) || observed.legs.some(l => l.collateralMint !== this.network.collateralMint || l.groupAddress !== record.groupAddress)) continue;
      observed.legs.forEach((leg, legIndex) => { const market = new PublicKey(leg.address); index.set(leg.address, { market: leg.address, group: record.groupAddress, legIndex, label: leg.label, groupName: record.name, approvalStatus: record.approvalStatus, yesMint: client.yesMint(market).toBase58(), noMint: client.noMint(market).toBase58() }); });
    }
    const tracked = await this.db.$queryRaw<Array<{ market: string; sources: string[] }>>`
      SELECT market, array_agg(DISTINCT source) AS sources FROM (
        SELECT "market" AS market, 'recorded_activity' AS source FROM "WalletReceipt" WHERE "wallet" = ${wallet}
        UNION ALL
        SELECT "market", 'tracked_claim' AS source FROM "TrackedClaimAttempt" WHERE "wallet" = ${wallet} AND (${browserScope === undefined} OR "browserScope" = ${browserScope ?? null})
        UNION ALL
        SELECT leg->>'market' AS market, 'tracked_basket' AS source FROM "TrackedBasketPlan" p
        CROSS JOIN LATERAL jsonb_array_elements(p."legs"::jsonb) leg WHERE p."wallet" = ${wallet} AND (${browserScope === undefined} OR p."browserScope" = ${browserScope ?? null})
      ) owned WHERE market COLLATE "C" > ${cursor} COLLATE "C" GROUP BY market ORDER BY market COLLATE "C" LIMIT ${pageSize + 1}`;
    const markets = new Map(tracked.map(row => [row.market, { market: row.market, sources: [...row.sources] }]));
    let inventory: Awaited<ReturnType<typeof readWalletTokenInventory>> | null = null;
    try { inventory = await this.reads.inventory(client, this.network, new PublicKey(wallet)); } catch { /* Stored signer-scoped records remain usable with an explicit outage flag. */ }
    const known = new Set<string>();
    for (const entry of index.values()) {
      known.add(entry.yesMint); known.add(entry.noMint);
      if (inventory?.positiveMints.some(m => m === entry.yesMint || m === entry.noMint) && entry.market > cursor) {
        const row = markets.get(entry.market) ?? { market: entry.market, sources: [] };
        row.sources.push("catalog_holding"); markets.set(entry.market, row);
      }
    }
    const ordered = [...markets.values()];
    // Match Postgres C-collation ordering using code-point order, independent of the host locale.
    ordered.sort((a, b) => a.market < b.market ? -1 : a.market > b.market ? 1 : 0);
    const page = ordered.slice(0, pageSize);
    return {
      wallet, markets: page.map(row => ({ ...row, ...(index.get(row.market) ?? { group: null, legIndex: null, label: `Recorded market ${row.market.slice(0, 8)}`, groupName: null, approvalStatus: null }) })),
      nextCursor: ordered.length > pageSize ? page.at(-1)!.market : null,
      inventoryObservedSlot: inventory?.slot ?? null, inventoryUnavailable: inventory === null,
      truncated: records.length > 1000 || inventory?.truncated === true,
      unmatchedMintCount: inventory ? inventory.positiveMints.filter(m => m !== this.network.collateralMint && !known.has(m)).length : null,
      coverage: "current_catalog_and_tracked_markets", historyIncomplete: true, executionEnabled: false,
    };
  }
}
