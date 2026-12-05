import { backendOrigin } from "../backend-origin";

export async function readMarketAvailability(backend: string, group: string, signal: AbortSignal) {
  const response = await fetch(`${backendOrigin(backend)}/capabilities?group=${encodeURIComponent(group)}`, { signal, cache: "no-store" });
  if (!response.ok) throw new Error("Market capabilities are unavailable.");
  const result = await response.json() as Record<"buy" | "reduce" | "claim", { enabled: boolean; reason: string | null }> & { atomicExit?: { enabled: boolean; reason: string | null }; atomicBuy?: { enabled: boolean; reason: string | null }; atomicWallets?: string[] };
  if (!result.buy || !result.reduce || !result.claim) throw new Error("Market capabilities could not be verified.");
  return result;
}

/** The key a measured wallet type is listed under in HOSTED_ATOMIC_WALLETS. */
export function atomicWalletKey(session: { kind: string; walletName?: string } | null | undefined): string | null {
  if (!session) return null;
  if (session.kind === "guest" || session.kind === "phantom") return session.kind;
  const name = session.walletName?.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32);
  return name || null;
}
