export const DEVNET_GENESIS_HASH = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
export const MAINNET_GENESIS_HASH = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
export const PREDICT_PROGRAM_ID = "GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y";
export const DEVNET_MUSDC_MINT = "3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ";
export const MAINNET_USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

export class DevnetSendRefused extends Error {
  readonly code = "devnet_send_refused";

  constructor(message: string) {
    super(message);
    this.name = "DevnetSendRefused";
  }
}

export type NetworkConfig = {
  cluster: string;
  rpcUrl: string;
  /** Extra devnet providers tried in order when the primary is rate limited or down. */
  rpcFallbackUrls?: readonly string[];
  wsUrl?: string;
  programId: string;
  collateralMint: string;
  genesisHash?: string;
};

export function assertDevnetSendAllowed(config: NetworkConfig): void {
  if (config.cluster !== "devnet") {
    throw new DevnetSendRefused(`Refusing send on cluster ${config.cluster || "unknown"}.`);
  }
  if (config.collateralMint !== DEVNET_MUSDC_MINT) {
    throw new DevnetSendRefused("Refusing send for a collateral mint other than devnet mUSDC.");
  }
  if (config.programId !== PREDICT_PROGRAM_ID) {
    throw new DevnetSendRefused("Refusing send for a program other than PREDICT pm-AMM.");
  }
  if (config.genesisHash !== undefined && config.genesisHash !== DEVNET_GENESIS_HASH) {
    throw new DevnetSendRefused("Refusing send because the genesis hash is not Solana devnet.");
  }
}

export function loadNetworkConfig(env: NodeJS.ProcessEnv = process.env): NetworkConfig {
  const rpcUrl = env.SOLANA_RPC_URL ?? "";
  const wsUrl = env.SOLANA_WS_URL ?? heliusWebSocketEndpoint(rpcUrl);
  return {
    cluster: env.SOLANA_CLUSTER ?? "",
    rpcUrl,
    rpcFallbackUrls: [...new Set((env.SOLANA_RPC_FALLBACK_URLS ?? "").split(",").map(url => url.trim()).filter(url => url && url !== rpcUrl))],
    wsUrl,
    programId: env.PREDICT_PROGRAM_ID ?? "",
    collateralMint: env.PREDICT_COLLATERAL_MINT ?? "",
    genesisHash: env.SOLANA_GENESIS_HASH,
  };
}

/** Helius serves HTTP and WebSocket RPC at the same path and API key; allow an explicit WS URL to override. */
function heliusWebSocketEndpoint(rpcUrl: string): string {
  try {
    const endpoint = new URL(rpcUrl);
    if (endpoint.protocol !== "https:" || !endpoint.hostname.endsWith(".helius-rpc.com")) return "";
    endpoint.protocol = "wss:";
    return endpoint.toString();
  } catch { return ""; }
}

export function loadPublicNetworkConfig(env: NodeJS.ProcessEnv = process.env): NetworkConfig {
  return {
    cluster: env.NEXT_PUBLIC_SOLANA_CLUSTER ?? "",
    rpcUrl: env.NEXT_PUBLIC_SOLANA_RPC_URL ?? "",
    programId: env.NEXT_PUBLIC_PREDICT_PROGRAM_ID ?? "",
    collateralMint: env.NEXT_PUBLIC_PREDICT_COLLATERAL_MINT ?? "",
  };
}
