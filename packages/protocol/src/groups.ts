import { createRequire } from "node:module";
import type { MarketAccount, PmAmmClient } from "@pm-amm/sdk";
import type { ObservedGroup } from "@paritypilot/domain";
import { Connection, PublicKey, type AccountInfo } from "@solana/web3.js";
import { mapGroupAccount } from "./group-map.js";
import { type NetworkConfig, assertDevnetSendAllowed } from "./network.js";

// The SDK's ESM build imports { BN } from Anchor. Node's native loader resolves
// Anchor to its CommonJS entry, which does not expose that named export, so a
// static import crashes the catalog process. The package main is the CJS build.
const { PmAmmClient: PmAmmClientRuntime } = createRequire(import.meta.url)("@pm-amm/sdk") as {
  PmAmmClient: {
    readOnly(
      connection: Connection,
      programId: PublicKey,
      collateralMint: PublicKey,
      options?: { commitment?: string },
    ): PmAmmClient;
  };
};

export { decodeAccountName, mapGroupAccount } from "./group-map.js";

export type CatalogReadRow = {
  group: ObservedGroup;
  markets: (object | null)[];
};

export async function readCatalogRows(
  client: PmAmmClient,
  slot: string,
  observedAtUnix: number,
): Promise<CatalogReadRow[]> {
  const groups = await client.fetchAllGroups();
  const selected = groups.map((row) => ({
    address: row.publicKey.toBase58(),
    account: row.account,
    legs: row.account.legs.slice(0, row.account.legCount),
  }));
  const markets = await readLegMarkets(
    client,
    selected.flatMap((row) => row.legs),
  );
  let cursor = 0;
  return selected.map((row) => {
    const slice = markets.slice(cursor, cursor + row.legs.length).map(market =>
      market?.authority.equals(row.account.authority) ? market : null);
    cursor += row.legs.length;
    return {
      group: mapGroupAccount({
        programId: client.programId.toBase58(),
        groupAddress: row.address,
        group: row.account,
        markets: slice,
        slot,
        observedAtUnix,
      }),
      markets: slice,
    };
  });
}

export async function readObservedGroups(
  client: PmAmmClient,
  slot: string,
  observedAtUnix: number,
): Promise<ObservedGroup[]> {
  const rows = await readCatalogRows(client, slot, observedAtUnix);
  return rows.map((row) => row.group);
}

export function openReadClient(config: NetworkConfig, timeoutMs?: number): { connection: Connection; client: PmAmmClient } {
  assertDevnetSendAllowed(config);
  if (!config.rpcUrl) {
    throw new Error("Refusing a catalog read without an RPC URL.");
  }
  const connection = new Connection(config.rpcUrl, timeoutMs === undefined ? "confirmed" : {
    commitment: "confirmed",
    disableRetryOnRateLimit: true,
    fetchMiddleware: (url, init, request) => {
      const timeout = AbortSignal.timeout(timeoutMs);
      request(url, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout });
    },
  });
  const client = PmAmmClientRuntime.readOnly(
    connection,
    new PublicKey(config.programId),
    new PublicKey(config.collateralMint),
    { commitment: "confirmed" },
  );
  return { connection, client };
}

/** One bad leg must not discard the rest of the catalog. */
async function readLegMarkets(client: PmAmmClient, legs: PublicKey[]): Promise<(MarketAccount | null)[]> {
  const markets: (MarketAccount | null)[] = [];
  for (let start = 0; start < legs.length; start += 100) {
    const slice = legs.slice(start, start + 100);
    const infos = await client.connection.getMultipleAccountsInfo(slice, "confirmed");
    markets.push(...infos.map((info, index) => decodeQuoteMarket(client, slice[index]!, info)));
  }
  return markets;
}

/** Re-read the group and its three legs together before publishing a sized quote. */
export async function readQuoteGroup(client: PmAmmClient, address: PublicKey, now: () => number): Promise<CatalogReadRow | null> {
  const group = await client.fetchGroup(address);
  if (!group || group.legCount !== 3) return null;
  const keys = group.legs.slice(0, group.legCount);
  const observedAtUnix = now();
  const { context, value } = await client.connection.getMultipleAccountsInfoAndContext([address, ...keys], { commitment: "confirmed" });
  const groupInfo = value[0];
  if (!groupInfo?.owner.equals(client.programId)) return null;
  const current = client.program.coder.accounts.decode("groupMarket", groupInfo.data) as typeof group;
  if (current.legCount !== 3 || !current.legs.slice(0, 3).every((leg, i) => leg.equals(keys[i]!))) return null;
  const markets = value.slice(1).map((info, i) => {
    const market = decodeQuoteMarket(client, keys[i]!, info);
    return market?.authority.equals(current.authority) ? market : null;
  });
  if (markets.length !== 3 || markets.some(market => market === null)) return null;
  return {
    group: mapGroupAccount({
      programId: client.programId.toBase58(), groupAddress: address.toBase58(), group: current,
      markets, observedAtUnix, slot: String(context.slot),
    }),
    markets,
  };
}

function decodeQuoteMarket(client: PmAmmClient, address: PublicKey, info: AccountInfo<Buffer> | null): MarketAccount | null {
  if (!info?.owner.equals(client.programId)) return null;
  try {
    const account = client.program.coder.accounts.decode("market", info.data) as MarketAccount;
    return account.yesMint.equals(client.yesMint(address)) && account.noMint.equals(client.noMint(address)) &&
      account.vault.equals(client.marketVault(address)) ? account : null;
  } catch { return null; }
}
