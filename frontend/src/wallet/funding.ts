import { canRequestFunds } from "@paritypilot/domain/wallet";

export const PREDICT_FAUCET_URL = "https://pm-amm-devnet.vercel.app/api/faucet";

export type FaucetReport = {
  ok: boolean;
  message: string;
  retryAfterSeconds: number | null;
};

export function interpretFaucetResponse(status: number, body: unknown, retryAfterHeader: string | null): FaucetReport {
  const retryAfterSeconds = retryAfterSecondsFrom(retryAfterHeader);
  const record = asRecord(body);
  const error = typeof record.error === "string" ? record.error.slice(0, 240) : null;
  if (status === 429) {
    return {
      ok: false,
      message: error ?? "The faucet asked us to wait before another request.",
      retryAfterSeconds,
    };
  }
  if (status !== 200 || record.ok !== true) {
    return {
      ok: false,
      message: error ?? "The faucet did not return test funds.",
      retryAfterSeconds,
    };
  }
  if (record.solSkipped === "reserve") {
    return {
      ok: true,
      message: "Test USDC was sent, but no SOL: the faucet is out of Devnet SOL right now. Buying needs a little SOL for network fees. Get some from the Solana Devnet faucet below.",
      retryAfterSeconds: null,
    };
  }
  if (record.solSkipped === "ip-cap") {
    return {
      ok: true,
      message: "Test USDC was sent, but no SOL: the faucet has given this network its SOL limit for now. Buying needs a little SOL for network fees. Get some from the Solana Devnet faucet below.",
      retryAfterSeconds: null,
    };
  }
  return {
    ok: true,
    message: "Test funds were sent. The balances below are read from Devnet.",
    retryAfterSeconds: null,
  };
}

export async function requestGuestFunds(publicKey: string, fetchImpl: typeof fetch = fetch): Promise<FaucetReport> {
  let response: Response;
  try {
    response = await fetchImpl(PREDICT_FAUCET_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ wallet: publicKey, role: "player" }),
    });
  } catch {
    return { ok: false, message: "The faucet could not be reached.", retryAfterSeconds: null };
  }
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  return interpretFaucetResponse(response.status, body, response.headers.get("retry-after"));
}

export function fundingAllowed(input: { inFlight: boolean; retryAfterUnix: number | null; nowUnix: number }): boolean {
  return canRequestFunds(input);
}

function retryAfterSecondsFrom(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number(header);
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  return Math.ceil(seconds);
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) return value as Record<string, unknown>;
  return {};
}
