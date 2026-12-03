import { Connection, PublicKey } from "@solana/web3.js";
import type { NetworkConfig } from "@paritypilot/protocol";

export class HeliusAccountWatch {
  private readonly connection: Connection;
  private readonly listeners = new Map<string, number>();
  private readonly walletListeners = new Map<string, { id: number; callbacks: Set<() => void> }>();
  private slotListener: number | null = null;
  private lastNotificationUnix: number | null = null;
  private reconnects = 0;
  private lastSlot: number | null = null;
  private lastSlotAt = 0;
  private wasDisconnected = false;
  private onChange: (() => void) | null = null;

  constructor(network: NetworkConfig) {
    if (!network.wsUrl) throw new Error("SOLANA_WS_URL is required for Helius live updates.");
    let parsed: URL;
    try { parsed = new URL(network.wsUrl); } catch { throw new Error("SOLANA_WS_URL must be a valid WebSocket endpoint."); }
    if (parsed.protocol !== "wss:" && !(parsed.protocol === "ws:" && ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname))) {
      throw new Error("SOLANA_WS_URL must use WSS outside loopback development.");
    }
    this.connection = new Connection(network.rpcUrl, { commitment: "confirmed", wsEndpoint: network.wsUrl });
  }

  start(onChange: () => void) {
    this.onChange = onChange;
    this.slotListener = this.connection.onSlotChange(slot => {
      if (this.wasDisconnected) { this.reconnects++; this.wasDisconnected = false; }
      if (this.lastSlot !== null && slot.slot < this.lastSlot) this.reconnects++;
      this.lastSlot = slot.slot;
      this.lastSlotAt = Math.floor(Date.now() / 1000);
    });
  }

  async sync(addresses: readonly string[]) {
    const wanted = new Set(addresses);
    for (const [address, id] of this.listeners) {
      if (wanted.has(address)) continue;
      this.listeners.delete(address);
      void this.connection.removeAccountChangeListener(id).catch(() => undefined);
    }
    for (const address of wanted) {
      if (this.listeners.has(address)) continue;
      try {
        const key = new PublicKey(address);
        const id = this.connection.onAccountChange(key, () => {
          this.lastNotificationUnix = Math.floor(Date.now() / 1000);
          this.onChange?.();
        }, "confirmed");
        this.listeners.set(address, id);
      } catch { /* A malformed catalog address must not stop other subscriptions. */ }
    }
  }

  watchWallet(wallet: string, onChange: () => void) {
    const existing = this.walletListeners.get(wallet);
    if (existing) existing.callbacks.add(onChange);
    else {
      const key = new PublicKey(wallet);
      const callbacks = new Set([onChange]);
      const id = this.connection.onAccountChange(key, () => { this.lastNotificationUnix = Math.floor(Date.now() / 1000); callbacks.forEach(callback => callback()); }, "confirmed");
      this.walletListeners.set(wallet, { id, callbacks });
    }
    return () => {
      const current = this.walletListeners.get(wallet);
      if (!current) return;
      current.callbacks.delete(onChange);
      if (current.callbacks.size === 0) {
        this.walletListeners.delete(wallet);
        void this.connection.removeAccountChangeListener(current.id).catch(() => undefined);
      }
    };
  }

  health() {
    const now = Math.floor(Date.now() / 1000);
    const connected = this.lastSlotAt > 0 && now - this.lastSlotAt <= 30;
    if (this.lastSlotAt > 0 && !connected) this.wasDisconnected = true;
    return {
      configured: true,
      connected,
      subscriptionCount: this.listeners.size + this.walletListeners.size,
      lastNotificationUnix: this.lastNotificationUnix,
      reconnects: this.reconnects,
      fallbackMode: this.lastSlotAt === 0 || now - this.lastSlotAt > 30,
    };
  }

  async stop() {
    await Promise.allSettled([...this.listeners.values()].map(id => this.connection.removeAccountChangeListener(id)));
    await Promise.allSettled([...this.walletListeners.values()].map(({ id }) => this.connection.removeAccountChangeListener(id)));
    this.listeners.clear();
    this.walletListeners.clear();
    if (this.slotListener !== null) await this.connection.removeSlotChangeListener(this.slotListener).catch(() => undefined);
    this.slotListener = null;
  }
}
