import type { ServerResponse } from "node:http";

export type LiveEvent = { kind: "market_changed" | "wallet_changed"; atUnix: number; group?: string };

/** In-process fanout; messages are invalidation hints, never market data or authorization. */
export class RealtimeHub {
  private readonly marketClients = new Set<ServerResponse>();
  private readonly walletClients = new Map<string, Set<ServerResponse>>();

  attachMarket(response: ServerResponse) { this.attach(this.marketClients, response); }
  attachWallet(wallet: string, response: ServerResponse) {
    const clients = this.walletClients.get(wallet) ?? new Set<ServerResponse>();
    this.walletClients.set(wallet, clients);
    this.attach(clients, response, () => { if (!clients.size) this.walletClients.delete(wallet); });
  }

  marketChanged(atUnix: number, group?: string) {
    this.publish(this.marketClients, { kind: "market_changed", atUnix, ...(group ? { group } : {}) });
  }

  walletChanged(wallet: string, atUnix: number, group?: string) {
    const clients = this.walletClients.get(wallet);
    if (clients) this.publish(clients, { kind: "wallet_changed", atUnix, ...(group ? { group } : {}) });
  }

  counts() { return { marketClients: this.marketClients.size, walletClients: [...this.walletClients.values()].reduce((sum, clients) => sum + clients.size, 0) }; }

  private attach(clients: Set<ServerResponse>, response: ServerResponse, afterClose?: () => void) {
    response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store, no-transform", connection: "keep-alive", "x-accel-buffering": "no" });
    response.write(": connected\n\n");
    clients.add(response);
    const keepalive = setInterval(() => { if (!response.destroyed) response.write(": keepalive\n\n"); }, 20_000).unref();
    response.on("close", () => { clearInterval(keepalive); clients.delete(response); afterClose?.(); });
  }

  private publish(clients: Set<ServerResponse>, event: LiveEvent) {
    const payload = `event: invalidate\ndata: ${JSON.stringify(event)}\n\n`;
    for (const client of clients) if (!client.destroyed) client.write(payload);
  }
}
