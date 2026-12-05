import { DEVNET_GENESIS_HASH } from "./network.js";

type Fetch = typeof fetch;

type Endpoint = {
  url: string;
  /** Unix milliseconds before which this endpoint is skipped after a rate limit or outage. */
  coolingUntil: number;
  failures: number;
  /** Fallbacks must prove they serve devnet before carrying any request. The primary is checked by every send path. */
  genesis: "unchecked" | "verified" | "rejected";
};

const BASE_COOLDOWN_MS = 15_000;
const MAX_COOLDOWN_MS = 10 * 60_000;

/** Status codes that say "try another provider", not "your request is wrong". */
function retryable(status: number) {
  return status === 429 || status === 408 || status >= 500;
}

export type FailoverFetch = Fetch & { endpoints(): readonly { url: string; healthy: boolean }[] };

/**
 * A fetch for Solana JSON-RPC that moves to the next configured provider when one is
 * rate limited or unreachable. Requests addressed to any other URL pass through untouched.
 *
 * Fallbacks are only used after their genesis hash matches devnet, so a misconfigured
 * mainnet fallback can never serve reads that a devnet send relies on.
 */
export function createFailoverFetch(primary: string, fallbacks: readonly string[], options: { fetch?: Fetch; now?: () => number } = {}): FailoverFetch {
  const baseFetch = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const endpoints: Endpoint[] = [primary, ...fallbacks.filter(url => url && url !== primary)]
    .map((url, index) => ({ url, coolingUntil: 0, failures: 0, genesis: index === 0 ? "verified" : "unchecked" }));

  async function verifyGenesis(endpoint: Endpoint): Promise<boolean> {
    if (endpoint.genesis !== "unchecked") return endpoint.genesis === "verified";
    try {
      const response = await baseFetch(endpoint.url, {
        method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(5_000),
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getGenesisHash" }),
      });
      if (!response.ok) return false; // Leave unchecked so a later attempt can verify it.
      const body = await response.json() as { result?: unknown };
      endpoint.genesis = body.result === DEVNET_GENESIS_HASH ? "verified" : "rejected";
      if (endpoint.genesis === "rejected") process.stderr?.write?.("rpc_fallback_rejected_non_devnet\n");
    } catch { return false; }
    return endpoint.genesis === "verified";
  }

  function cool(endpoint: Endpoint) {
    endpoint.failures++;
    endpoint.coolingUntil = now() + Math.min(MAX_COOLDOWN_MS, BASE_COOLDOWN_MS * 2 ** (endpoint.failures - 1));
  }

  const failover = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const requested = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (endpoints.length === 1 || !endpoints.some(endpoint => endpoint.url === requested)) return baseFetch(input, init);

    const at = now();
    // Healthy endpoints in configured order, then cooling ones as a last resort so a
    // full outage still surfaces the provider's own error instead of a synthetic one.
    const ordered = [...endpoints.filter(endpoint => endpoint.coolingUntil <= at), ...endpoints.filter(endpoint => endpoint.coolingUntil > at)]
      .filter(endpoint => endpoint.genesis !== "rejected");
    let last: Response | undefined;
    let lastError: unknown;
    for (const endpoint of ordered) {
      if (init?.signal?.aborted) break;
      if (!await verifyGenesis(endpoint)) continue;
      try {
        const response = await baseFetch(endpoint.url, init);
        if (!retryable(response.status)) {
          endpoint.failures = 0;
          endpoint.coolingUntil = 0;
          return response;
        }
        cool(endpoint);
        last = response;
      } catch (error) {
        if (init?.signal?.aborted) throw error;
        cool(endpoint);
        lastError = error;
      }
    }
    if (last) return last;
    throw lastError ?? new Error("No devnet RPC endpoint is available.");
  }) as FailoverFetch;
  failover.endpoints = () => endpoints.map(endpoint => ({ url: endpoint.url, healthy: endpoint.genesis !== "rejected" && endpoint.coolingUntil <= now() }));
  return failover;
}

const shared = new Map<string, FailoverFetch>();

/** One failover instance per endpoint list, so cooldowns persist across short-lived clients. */
export function rpcFetchFor(config: { rpcUrl: string; rpcFallbackUrls?: readonly string[] }): FailoverFetch {
  const key = [config.rpcUrl, ...(config.rpcFallbackUrls ?? [])].join("\n");
  let existing = shared.get(key);
  if (!existing) {
    existing = createFailoverFetch(config.rpcUrl, config.rpcFallbackUrls ?? []);
    shared.set(key, existing);
  }
  return existing;
}
