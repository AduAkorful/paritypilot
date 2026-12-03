import { backendOrigin } from "../backend-origin";

export async function readMarketAvailability(backend: string, group: string, signal: AbortSignal) {
  const response = await fetch(`${backendOrigin(backend)}/capabilities?group=${encodeURIComponent(group)}`, { signal, cache: "no-store" });
  if (!response.ok) throw new Error("Market capabilities are unavailable.");
  const result = await response.json() as Record<"buy" | "reduce" | "claim", { enabled: boolean; reason: string | null }> & { atomicExit?: { enabled: boolean; reason: string | null }; atomicBuy?: { enabled: boolean; reason: string | null } };
  if (!result.buy || !result.reduce || !result.claim) throw new Error("Market capabilities could not be verified.");
  return result;
}
