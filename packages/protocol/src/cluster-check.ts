import type { Connection } from "@solana/web3.js";
import { assertDevnetSendAllowed, type NetworkConfig } from "./network.js";

const GENESIS_RECHECK_MS = 5 * 60_000;
const genesisVerified = new Map<string, number>();

/**
 * Cluster check for reads that only display a wallet's holdings. A cluster's genesis hash never changes, so one
 * successful check covers the endpoint for a few minutes. Anything that prepares a send or a claim asks every time.
 */
export async function assertClusterForMonitoring(connection: Connection, network: NetworkConfig): Promise<void> {
  const endpoint = connection.rpcEndpoint;
  if (endpoint && (genesisVerified.get(endpoint) ?? 0) >= Date.now() - GENESIS_RECHECK_MS) return;
  assertDevnetSendAllowed({ ...network, genesisHash: await connection.getGenesisHash() });
  if (endpoint) genesisVerified.set(endpoint, Date.now());
}
