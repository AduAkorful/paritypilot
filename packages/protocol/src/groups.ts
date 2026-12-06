import { supportedOutcomeCount } from "@paritypilot/domain";
import { createRequire } from "node:module";
import type { MarketAccount, PmAmmClient } from "@pm-amm/sdk";
import type { ObservedGroup } from "@paritypilot/domain";
import { Connection, PublicKey, type AccountInfo, type ConnectionConfig } from "@solana/web3.js";
import { mapGroupAccount } from "./group-map.js";
import { type NetworkConfig, assertDevnetSendAllowed } from "./network.js";
import { rpcFetchFor } from "./rpc-failover.js";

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

export type QuoteAccountSnapshot = {
  format: "predict-account-v1";
  programId: string;
  groupAddress: string;
  marketAddresses: string[];
  slot: string;
  observedAtUnix: number;
  groupData: string;
  marketData: string[];
};

export type CatalogReadRow = {
  group: ObservedGroup;
  markets: (object | null)[];
  quoteSnapshot?: QuoteAccountSnapshot;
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
  if (config.wsUrl) {
    let valid = false;
    try {
      const ws = new URL(config.wsUrl);
      valid = !!ws.host && (ws.protocol === "wss:" || ws.protocol === "ws:" && ["localhost", "127.0.0.1", "[::1]"].includes(ws.hostname));
    } catch { /* Invalid private endpoint. */ }
    if (!valid) throw new Error("Refusing a catalog read with an invalid WebSocket URL.");
  }
  const connectionOptions: ConnectionConfig = {
    commitment: "confirmed",
    fetch: rpcFetchFor(config),
    ...(config.wsUrl ? { wsEndpoint: config.wsUrl } : {}),
    ...(timeoutMs === undefined ? {} : {
      disableRetryOnRateLimit: true,
      fetchMiddleware: (url, init, request) => {
        const timeout = AbortSignal.timeout(timeoutMs);
        request(url, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout });
      },
    }),
  };
  const connection = new Connection(config.rpcUrl, connectionOptions);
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

/** Re-read the group and every outcome together before publishing a sized quote. */
export async function readQuoteGroup(client: PmAmmClient, address: PublicKey, now: () => number, commitment: "confirmed" | "finalized" = "confirmed"): Promise<CatalogReadRow | null> {
  const group = await client.fetchGroup(address);
  if (!group || !supportedOutcomeCount(group.legCount)) return null;
  const keys = group.legs.slice(0, group.legCount);
  const { context, value } = await client.connection.getMultipleAccountsInfoAndContext([address, ...keys], { commitment });
  // Age starts when the coherent group-and-leg response has arrived, not before
  // the RPC round trip consumes the quote's entire short freshness window.
  const observedAtUnix = now();
  const groupInfo = value[0];
  if (!groupInfo?.owner.equals(client.programId)) return null;
  const current = client.program.coder.accounts.decode("groupMarket", groupInfo.data) as typeof group;
  if (!supportedOutcomeCount(current.legCount) || current.legCount !== keys.length || !current.legs.slice(0, current.legCount).every((leg, i) => leg.equals(keys[i]!))) return null;
  const markets = value.slice(1).map((info, i) => {
    const market = decodeQuoteMarket(client, keys[i]!, info);
    return market?.authority.equals(current.authority) ? market : null;
  });
  if (markets.length !== current.legCount || markets.some(market => market === null)) return null;
  return {
    group: mapGroupAccount({
      programId: client.programId.toBase58(), groupAddress: address.toBase58(), group: current,
      markets, observedAtUnix, slot: String(context.slot),
    }),
    markets,
    quoteSnapshot: {
      format: "predict-account-v1", programId: client.programId.toBase58(), groupAddress: address.toBase58(),
      marketAddresses: keys.map(String), slot: String(context.slot), observedAtUnix,
      groupData: groupInfo.data.toString("base64"),
      marketData: value.slice(1).map(info => info!.data.toString("base64")),
    },
  };
}

function decodeQuoteMarket(client: PmAmmClient, address: PublicKey, info: AccountInfo<Buffer> | null): MarketAccount | null {
  if (!info?.owner.equals(client.programId)) return null;
  try {
    const account = client.program.coder.accounts.decode("market", info.data) as MarketAccount;
    const expected = derivedAccounts(client, address);
    return account.yesMint.equals(expected.yesMint) && account.noMint.equals(expected.noMint) &&
      account.vault.equals(expected.vault) ? account : null;
  } catch { return null; }
}

// A market's mints and vault are derived from its address and the program, so they never change. Deriving
// them searches for an address off the curve, which was an eighth of every price pass when repeated.
const DERIVED_LIMIT = 2_000;
const derived = new Map<string, { yesMint: PublicKey; noMint: PublicKey; vault: PublicKey }>();
function derivedAccounts(client: PmAmmClient, address: PublicKey) {
  const key = `${client.programId.toBase58()}:${address.toBase58()}`;
  let found = derived.get(key);
  if (!found) {
    found = { yesMint: client.yesMint(address), noMint: client.noMint(address), vault: client.marketVault(address) };
    if (derived.size >= DERIVED_LIMIT) derived.delete(derived.keys().next().value!);
    derived.set(key, found);
  }
  return found;
}


const RPC_ACCOUNT_LIMIT = 100;

/** Decode the coherent account batch captured by readQuoteGroup without contacting RPC. */
export function decodeQuoteSnapshot(client: PmAmmClient, snapshot: QuoteAccountSnapshot): CatalogReadRow {
  if (snapshot.format !== "predict-account-v1" || snapshot.programId !== client.programId.toBase58() ||
      !/^\d+$/.test(snapshot.slot) || !Number.isSafeInteger(snapshot.observedAtUnix) || snapshot.observedAtUnix < 0 ||
      !supportedOutcomeCount(snapshot.marketAddresses.length) || new Set(snapshot.marketAddresses).size !== snapshot.marketAddresses.length || snapshot.marketData.length !== snapshot.marketAddresses.length) {
    throw new Error("Invalid quote snapshot identity");
  }
  const group = client.program.coder.accounts.decode("groupMarket", Buffer.from(snapshot.groupData, "base64")) as NonNullable<Awaited<ReturnType<PmAmmClient["fetchGroup"]>>>;
  const address = new PublicKey(snapshot.groupAddress);
  if (!address.equals(client.groupPda(BigInt(group.groupId.toString()))) || group.legCount !== snapshot.marketAddresses.length ||
      !snapshot.marketAddresses.every((market, index) => group.legs[index]?.toBase58() === market)) throw new Error("Historical group accounts disagree");
  const markets = snapshot.marketData.map((data, index) => {
    const key = new PublicKey(snapshot.marketAddresses[index]!);
    const account = client.program.coder.accounts.decode("market", Buffer.from(data, "base64")) as MarketAccount;
    if (!account.group.equals(address) || !account.authority.equals(group.authority) ||
        !account.collateralMint.equals(client.collateralMint) || !account.yesMint.equals(client.yesMint(key)) ||
        !account.noMint.equals(client.noMint(key)) || !account.vault.equals(client.marketVault(key))) {
      throw new Error("Historical market accounts disagree");
    }
    return account;
  });
  return { group: mapGroupAccount({ programId: snapshot.programId, groupAddress: snapshot.groupAddress,
    group, markets, slot: snapshot.slot, observedAtUnix: snapshot.observedAtUnix }), markets };
}

/**
 * Reads several known groups and their legs in as few RPC calls as the account limit allows, so every market in
 * one call shares one slot and one round trip. A group whose legs no longer match the known addresses is reported as failed.
 */
export async function readQuoteGroups(client: PmAmmClient, known: readonly { address: string; legs: readonly string[] }[], now: () => number, commitment: "confirmed" | "finalized" = "confirmed"): Promise<{ rows: CatalogReadRow[]; failed: string[] }> {
  const usable = known.filter(item => supportedOutcomeCount(item.legs.length));
  const failed = known.filter(item => !supportedOutcomeCount(item.legs.length)).map(item => item.address);
  const rows: CatalogReadRow[] = [];
  // One account for the group and one per outcome; the RPC limit is 100 accounts a call.
  const chunks: Array<typeof usable> = [];
  let size = 0;
  for (const item of usable) {
    const needed = item.legs.length + 1;
    if (chunks.length === 0 || size + needed > RPC_ACCOUNT_LIMIT) { chunks.push([]); size = 0; }
    chunks.at(-1)!.push(item);
    size += needed;
  }
  for (const chunk of chunks) {
    const offsets: number[] = [];
    const keys: PublicKey[] = [];
    for (const item of chunk) {
      offsets.push(keys.length);
      keys.push(new PublicKey(item.address), ...item.legs.map(leg => new PublicKey(leg)));
    }
    const { context, value } = await client.connection.getMultipleAccountsInfoAndContext(keys, { commitment });
    const observedAtUnix = now();
    for (const [index, item] of chunk.entries()) {
      try {
        const start = offsets[index]!, end = start + item.legs.length + 1;
        const legKeys = keys.slice(start + 1, end), infos = value.slice(start, end);
        const groupInfo = infos[0];
        if (!groupInfo?.owner.equals(client.programId)) { failed.push(item.address); continue; }
        const current = client.program.coder.accounts.decode("groupMarket", groupInfo.data) as NonNullable<Awaited<ReturnType<PmAmmClient["fetchGroup"]>>>;
        if (current.legCount !== legKeys.length || !current.legs.slice(0, current.legCount).every((leg, i) => leg.equals(legKeys[i]!))) { failed.push(item.address); continue; }
        const markets = infos.slice(1).map((info, i) => {
          const market = decodeQuoteMarket(client, legKeys[i]!, info ?? null);
          return market?.authority.equals(current.authority) ? market : null;
        });
        if (markets.length !== legKeys.length || markets.some(market => market === null)) { failed.push(item.address); continue; }
        rows.push({
          group: mapGroupAccount({ programId: client.programId.toBase58(), groupAddress: item.address, group: current, markets, observedAtUnix, slot: String(context.slot) }),
          markets,
          quoteSnapshot: {
            format: "predict-account-v1", programId: client.programId.toBase58(), groupAddress: item.address,
            marketAddresses: legKeys.map(String), slot: String(context.slot), observedAtUnix,
            groupData: groupInfo.data.toString("base64"),
            marketData: infos.slice(1).map(info => info!.data.toString("base64")),
          },
        });
      } catch { failed.push(item.address); }
    }
  }
  return { rows, failed };
}
