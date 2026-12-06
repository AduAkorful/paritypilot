import { supportedOutcomeCount } from "@paritypilot/domain";
import type { ApprovalStatus, WalletMarketDiscovery } from "@paritypilot/domain";
import type { PrismaClient } from "@prisma/client";
import { PublicKey } from "@solana/web3.js";
import { openReadClient, readWalletTokenInventory, type NetworkConfig } from "@paritypilot/protocol";
import type { CatalogService } from "../catalog/service.js";
export const PORTFOLIO_RPC_TIMEOUT_MS = 5_000;
const chain = { open: (network: NetworkConfig) => openReadClient(network, PORTFOLIO_RPC_TIMEOUT_MS), inventory: readWalletTokenInventory };
// A market's outcome mints are derived from its address and the program, so they never change. Deriving them
// for every market in the catalog took most of a second of processor time on each Portfolio read.
const MINT_CACHE_LIMIT = 20_000;
const mintCache = new Map<string, { yesMint: string; noMint: string }>();
function outcomeMints(client: ReturnType<typeof chain.open>["client"], address: string) {
  const key = `${client.programId.toBase58()}:${address}`;
  let found = mintCache.get(key);
  if (!found) {
    const market = new PublicKey(address);
    found = { yesMint: client.yesMint(market).toBase58(), noMint: client.noMint(market).toBase58() };
    if (mintCache.size >= MINT_CACHE_LIMIT) mintCache.delete(mintCache.keys().next().value!);
    mintCache.set(key, found);
  }
  return found;
}
export class WalletMarketDirectory {
  constructor(private readonly db: PrismaClient, private readonly catalog: CatalogService, private readonly network: NetworkConfig, private readonly reads = chain) {}
  async discover(wallet: string, cursor = "", pageSize = 50, browserScope?: string): Promise<WalletMarketDiscovery> {
    const { client } = this.reads.open(this.network);
    const records = await this.catalog.list();
    const index = new Map<string, { market: string; group: string; legIndex: number; label: string; groupName: string; approvalStatus: ApprovalStatus; yesMint: string; noMint: string }>();
    for (const record of records.slice(0, 1000)) {
      const observed = record.observation;
      if (!observed || observed.programId !== this.network.programId || observed.groupAddress !== record.groupAddress || !supportedOutcomeCount(observed.legs.length) || observed.legs.some(l => l.collateralMint !== this.network.collateralMint || l.groupAddress !== record.groupAddress)) continue;
      observed.legs.forEach((leg, legIndex) => { index.set(leg.address, { market: leg.address, group: record.groupAddress, legIndex, label: leg.label, groupName: record.name, approvalStatus: record.approvalStatus, ...outcomeMints(client, leg.address) }); });
    }
    // The wallet's token accounts are read from the chain while the database lists its recorded markets.
    const inventoryRead = this.reads.inventory(client, this.network, new PublicKey(wallet)).catch(() => null);
    const tracked = await this.db.$queryRaw<Array<{ market: string; sources: string }>>`
      SELECT market, group_concat(DISTINCT source) AS sources FROM (
        SELECT "market" AS market, 'recorded_activity' AS source FROM "WalletReceipt" WHERE "wallet" = ${wallet}
        UNION ALL
        SELECT "market", 'tracked_claim' AS source FROM "TrackedClaimAttempt" WHERE "wallet" = ${wallet} AND (${browserScope === undefined} OR "browserScope" = ${browserScope ?? null})
        UNION ALL
        SELECT json_extract(leg.value, '$.market') AS market, 'tracked_basket' AS source FROM "TrackedBasketPlan" p, json_each(p."legs") leg WHERE p."wallet" = ${wallet} AND (${browserScope === undefined} OR p."browserScope" = ${browserScope ?? null})
      ) owned WHERE market > ${cursor} GROUP BY market ORDER BY market LIMIT ${pageSize + 1}`;
    const markets = new Map(tracked.map(row => [row.market, { market: row.market, sources: row.sources.split(",") }]));
    // Stored signer-scoped records remain usable with an explicit outage flag when the chain read fails.
    const inventory: Awaited<ReturnType<typeof readWalletTokenInventory>> | null = await inventoryRead;
    const known = new Set<string>();
    for (const entry of index.values()) {
      known.add(entry.yesMint); known.add(entry.noMint);
      if (inventory?.positiveMints.some(m => m === entry.yesMint || m === entry.noMint) && entry.market > cursor) {
        const row = markets.get(entry.market) ?? { market: entry.market, sources: [] };
        row.sources.push("catalog_holding"); markets.set(entry.market, row);
      }
    }
    const ordered = [...markets.values()];
    // Match the database's binary text ordering using code-point order, independent of the host locale.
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
