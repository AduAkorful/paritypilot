import { supportedOutcomeCount } from "@paritypilot/domain";
import { assertDevnetSendAllowed, loadNetworkConfig, openReadClient, readCatalogRows, readQuoteGroup, readQuoteGroups, type NetworkConfig, type CatalogReadRow } from "@paritypilot/protocol";
import { PublicKey } from "@solana/web3.js";
import { quoteGroupMarkets } from "@paritypilot/protocol/quotes";
import { isQuoteableGroup } from "./refresh-policy.js";
import type { GroupQuote, ObservedGroup } from "@paritypilot/domain";

export type ChainReadResult = {
  chainHalted: boolean;
  reason: string | null;
  groups: ObservedGroup[];
  rows: CatalogReadRow[];
  quotes: { groupAddress: string; quote: GroupQuote }[];
  failedAddresses?: string[];
};

/** A cluster's genesis hash never changes, so one successful check covers this endpoint for a while. */
const GENESIS_RECHECK_MS = 10 * 60_000;
const genesisVerified = new Map<string, number>();

export async function readDevnetCatalog(config: NetworkConfig = loadNetworkConfig(), addresses?: readonly string[], knownLegs?: ReadonlyMap<string, readonly string[]>): Promise<ChainReadResult> {
  try {
    const { connection, client } = openReadClient(config, 5_000);
    if ((genesisVerified.get(config.rpcUrl) ?? 0) < Date.now() - GENESIS_RECHECK_MS) {
      const genesisHash = await connection.getGenesisHash();
      assertDevnetSendAllowed({ ...config, genesisHash });
      genesisVerified.set(config.rpcUrl, Date.now());
    }
    const now = () => Math.floor(Date.now() / 1000);
    const observedAtUnix = now();
    if (addresses && knownLegs && addresses.every(address => knownLegs.has(address))) {
      // Listed markets: one call for every group and leg, instead of two calls per market.
      const { rows: pricedRows, failed } = await readQuoteGroups(client, addresses.map(address => ({ address, legs: knownLegs.get(address)! })), now);
      return {
        chainHalted: false, reason: null, rows: pricedRows, groups: pricedRows.map(row => row.group), failedAddresses: failed,
        quotes: pricedRows.filter(row => isQuoteableGroup(row.group, observedAtUnix)).map(row => ({
          groupAddress: row.group.groupAddress,
          quote: { ...quoteGroupMarkets(row.markets, row.group.observedAtUnix), observationSlot: row.group.slot },
        })),
      };
    }
    const rows = addresses ? [] : await readCatalogRows(client, String(await connection.getSlot("confirmed")), observedAtUnix);
    const candidates = addresses ?? rows.filter(({ group, markets }) =>
      !group.resolved && group.startUnix <= observedAtUnix && group.endUnix > observedAtUnix &&
      supportedOutcomeCount(markets.length) && markets.every(Boolean) && group.legs.every(leg => leg.collateralMint === config.collateralMint)
    ).map(row => row.group.groupAddress);
    const pricedRows: CatalogReadRow[] = [];
    const failedAddresses: string[] = [];
    for (let offset = 0; offset < candidates.length; offset += 8) {
      const batch = candidates.slice(offset, offset + 8);
      const results = await Promise.allSettled(batch.map(address => readQuoteGroup(client, new PublicKey(address), now)));
      for (const [index, result] of results.entries()) {
        const address = batch[index]!;
        if (result.status === "fulfilled" && result.value) pricedRows.push(result.value);
        else failedAddresses.push(address);
      }
    }
    const observations = new Map(rows.map(row => [row.group.groupAddress, row.group]));
    for (const { group } of pricedRows) observations.set(group.groupAddress, group);
    return {
      chainHalted: false,
      reason: null,
      rows: pricedRows,
      groups: [...observations.values()],
      failedAddresses,
      quotes: pricedRows.filter(row => isQuoteableGroup(row.group, observedAtUnix)).map(row => ({
        groupAddress: row.group.groupAddress,
        quote: { ...quoteGroupMarkets(row.markets, row.group.observedAtUnix), observationSlot: row.group.slot },
      })),
    };
  } catch {
    return {
      chainHalted: true,
      reason: "devnet_catalog_unavailable",
      rows: [],
      groups: [],
      quotes: [],
    };
  }
}
