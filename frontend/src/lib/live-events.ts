import { backendUrl } from "@/lib/backend";

export function listenForMarketChanges(onChange: () => void, group?: string): () => void {
  const configured = backendUrl();
  if (!configured.ok || typeof EventSource === "undefined") return () => undefined;
  const source = new EventSource(`${configured.origin}/events/markets`);
  source.addEventListener("invalidate", event => {
    try {
      const payload = JSON.parse((event as MessageEvent<string>).data) as { kind?: string; group?: string };
      if (payload.kind === "market_changed" && (!group || !payload.group || payload.group === group)) onChange();
    } catch { /* Malformed invalidations are ignored; polling remains active. */ }
  });
  return () => source.close();
}

export function listenForWalletChanges(input: { backend: string; wallet: string; token: string; onChange: () => void; signal?: AbortSignal }) {
  const controller = new AbortController();
  input.signal?.addEventListener("abort", () => controller.abort(), { once: true });
  void (async () => {
    try {
      const response = await fetch(`${input.backend}/events/wallet`, { headers: {
        "x-wallet-public-key": input.wallet, "x-wallet-read-session": input.token,
      }, cache: "no-store", redirect: "error", signal: controller.signal });
      if (!response.ok || !response.body) return;
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (!controller.signal.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split("\n\n");
        buffer = frames.pop() ?? "";
        for (const frame of frames) {
          if (frame.includes("event: auth_expired")) { input.onChange(); controller.abort(); break; }
          if (!frame.includes("event: invalidate")) continue;
          try {
            const line = frame.split("\n").find(row => row.startsWith("data: "));
            const payload = JSON.parse(line?.slice(6) ?? "null") as { kind?: string };
            if (payload.kind === "wallet_changed") input.onChange();
          } catch { /* Ignore malformed events; explicit refresh remains available. */ }
        }
      }
    } catch { /* Session expiry, disconnect, and unsupported streams fall back to manual refresh. */ }
  })();
  return () => controller.abort();
}
