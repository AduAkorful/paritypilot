import { Connection, PublicKey } from "@solana/web3.js";
import { rpcFetchFor, type NetworkConfig } from "@paritypilot/protocol";

const HEALTH_CHECK_MS = 15_000;
/** No slot notification for this long means the socket is not delivering. */
const STALE_AFTER_SECONDS = 45;
const BASE_BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 10 * 60_000;
/** Wallet streams beyond this fall back to HTTP polling instead of holding a provider subscription each. */
const MAX_WALLET_SUBSCRIPTIONS = 500;
/** A refused socket errors on every retry; give up on this attempt after a few in a row. */
const MAX_CONSECUTIVE_SOCKET_ERRORS = 5;

/**
 * Account notifications are invalidation hints only; HTTP polling remains the source of truth.
 * web3.js reconnects a failed socket every second forever, which spends provider credits and
 * floods logs when the provider is refusing connections. This watch tears the socket down
 * after a stall and reconnects with exponential backoff, restoring every subscription.
 */
export class HeliusAccountWatch {
  private connection: Connection | null = null;
  private readonly accounts = new Set<string>();
  private readonly accountIds = new Map<string, number>();
  private readonly wallets = new Map<string, Set<() => void>>();
  private readonly walletIds = new Map<string, number>();
  private slotListener: number | null = null;
  private lastNotificationUnix: number | null = null;
  private reconnects = 0;
  private lastSlotAt = 0;
  private connectedAt = 0;
  private failures = 0;
  private socketErrors = 0;
  private retryTimer: NodeJS.Timeout | null = null;
  private monitor: NodeJS.Timeout | null = null;
  private onChange: (() => void) | null = null;
  private stopped = false;

  constructor(private readonly network: NetworkConfig) {
    if (!network.wsUrl) throw new Error("SOLANA_WS_URL is required for Helius live updates.");
    let parsed: URL;
    try { parsed = new URL(network.wsUrl); } catch { throw new Error("SOLANA_WS_URL must be a valid WebSocket endpoint."); }
    if (parsed.protocol !== "wss:" && !(parsed.protocol === "ws:" && ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname))) {
      throw new Error("SOLANA_WS_URL must use WSS outside loopback development.");
    }
  }

  start(onChange: () => void) {
    this.onChange = onChange;
    this.stopped = false;
    this.connect();
    this.monitor = setInterval(() => this.checkStall(), HEALTH_CHECK_MS);
    this.monitor.unref?.();
  }

  async sync(addresses: readonly string[]) {
    const wanted = new Set(addresses);
    for (const address of [...this.accounts]) {
      if (wanted.has(address)) continue;
      this.accounts.delete(address);
      this.unsubscribeAccount(address);
    }
    for (const address of wanted) {
      if (this.accounts.has(address)) continue;
      this.accounts.add(address);
      this.subscribeAccount(address);
    }
  }

  watchWallet(wallet: string, onChange: () => void) {
    const existing = this.wallets.get(wallet);
    if (existing) existing.add(onChange);
    else {
      if (this.wallets.size >= MAX_WALLET_SUBSCRIPTIONS) return () => undefined;
      new PublicKey(wallet); // Reject malformed input before it reaches the provider.
      this.wallets.set(wallet, new Set([onChange]));
      this.subscribeWallet(wallet);
    }
    return () => {
      const callbacks = this.wallets.get(wallet);
      if (!callbacks) return;
      callbacks.delete(onChange);
      if (callbacks.size > 0) return;
      this.wallets.delete(wallet);
      const id = this.walletIds.get(wallet);
      this.walletIds.delete(wallet);
      if (id !== undefined) void this.connection?.removeAccountChangeListener(id).catch(() => undefined);
    };
  }

  health() {
    const now = Math.floor(Date.now() / 1000);
    const connected = this.connection !== null && this.lastSlotAt > 0 && now - this.lastSlotAt <= 30;
    return {
      configured: true,
      connected,
      subscriptionCount: this.accounts.size + this.wallets.size,
      lastNotificationUnix: this.lastNotificationUnix,
      reconnects: this.reconnects,
      fallbackMode: !connected,
    };
  }

  async stop() {
    this.stopped = true;
    if (this.monitor) clearInterval(this.monitor);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.monitor = this.retryTimer = null;
    await this.teardown();
    this.accounts.clear();
    this.wallets.clear();
  }

  private connect() {
    if (this.stopped) return;
    this.retryTimer = null;
    this.connection = new Connection(this.network.rpcUrl, { commitment: "confirmed", wsEndpoint: this.network.wsUrl, fetch: rpcFetchFor(this.network) });
    this.connectedAt = Math.floor(Date.now() / 1000);
    this.socketErrors = 0;
    const connection = this.connection;
    rpcSocket(connection)?.on?.("error", () => {
      if (this.connection !== connection || this.lastSlotAt > 0) return;
      if (++this.socketErrors >= MAX_CONSECUTIVE_SOCKET_ERRORS) this.checkStall(true);
    });
    this.slotListener = this.connection.onSlotChange(() => {
      if (this.failures > 0) { this.reconnects++; this.failures = 0; }
      this.socketErrors = 0;
      this.lastSlotAt = Math.floor(Date.now() / 1000);
    });
    for (const address of this.accounts) this.subscribeAccount(address);
    for (const wallet of this.wallets.keys()) this.subscribeWallet(wallet);
  }

  private checkStall(refused = false) {
    if (this.stopped || !this.connection) return;
    const now = Math.floor(Date.now() / 1000);
    const lastSignal = Math.max(this.lastSlotAt, this.connectedAt);
    if (!refused && now - lastSignal < STALE_AFTER_SECONDS) return;
    this.failures++;
    const delay = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** (this.failures - 1));
    process.stderr.write(`realtime_socket_stalled retry_in_seconds=${Math.round(delay / 1000)}\n`);
    void this.teardown();
    this.retryTimer = setTimeout(() => this.connect(), delay);
    this.retryTimer.unref?.();
  }

  /** Drop every listener, then stop the socket so web3.js does not keep retrying it. */
  private async teardown() {
    const connection = this.connection;
    this.connection = null;
    this.lastSlotAt = 0;
    if (!connection) return;
    const removals = [
      ...[...this.accountIds.values()].map(id => connection.removeAccountChangeListener(id)),
      ...[...this.walletIds.values()].map(id => connection.removeAccountChangeListener(id)),
      ...(this.slotListener === null ? [] : [connection.removeSlotChangeListener(this.slotListener)]),
    ];
    this.accountIds.clear();
    this.walletIds.clear();
    this.slotListener = null;
    await Promise.allSettled(removals);
    stopSocket(connection);
  }

  private subscribeAccount(address: string) {
    if (!this.connection) return;
    try {
      const id = this.connection.onAccountChange(new PublicKey(address), () => {
        this.lastNotificationUnix = Math.floor(Date.now() / 1000);
        this.onChange?.();
      }, "confirmed");
      this.accountIds.set(address, id);
    } catch { /* A malformed catalog address must not stop other subscriptions. */ }
  }

  private unsubscribeAccount(address: string) {
    const id = this.accountIds.get(address);
    this.accountIds.delete(address);
    if (id !== undefined) void this.connection?.removeAccountChangeListener(id).catch(() => undefined);
  }

  private subscribeWallet(wallet: string) {
    if (!this.connection) return;
    const id = this.connection.onAccountChange(new PublicKey(wallet), () => {
      this.lastNotificationUnix = Math.floor(Date.now() / 1000);
      this.wallets.get(wallet)?.forEach(callback => callback());
    }, "confirmed");
    this.walletIds.set(wallet, id);
  }
}

type RpcSocket = {
  setAutoReconnect?: (enabled: boolean) => void;
  close?: (code?: number) => void;
  on?: (event: "error", listener: () => void) => void;
  reconnect_timer_id?: ReturnType<typeof setTimeout>;
};

function rpcSocket(connection: Connection): RpcSocket | undefined {
  return (connection as unknown as { _rpcWebSocket?: RpcSocket })._rpcWebSocket;
}

/**
 * web3.js keeps its websocket client private and configures it to reconnect forever, even with
 * no subscriptions left. Turning reconnection off and closing with the normal code (1000) is
 * the only way to stop a refused socket from retrying every second. If the internals change,
 * this degrades to the previous behaviour rather than failing.
 */
function stopSocket(connection: Connection) {
  const socket = rpcSocket(connection);
  if (!socket) return;
  try {
    socket.setAutoReconnect?.(false);
    if (socket.reconnect_timer_id !== undefined) clearTimeout(socket.reconnect_timer_id);
    socket.close?.(1000);
  } catch { /* Best effort: a socket that is already closed needs nothing more. */ }
}
