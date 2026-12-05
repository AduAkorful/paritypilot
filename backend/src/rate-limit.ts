import { isIP } from "node:net";

/**
 * Fixed-window counters keyed by client. When the table is full the oldest entry is evicted
 * instead of refusing every new client, so a flood of fresh addresses cannot lock out
 * legitimate users; it only shortens the memory of earlier windows.
 */
export class WindowLimiter {
  private readonly entries = new Map<string, { count: number; until: number }>();

  constructor(private readonly limit: number, private readonly windowMs = 60_000, private readonly capacity = 10_000) {}

  /** Adds `cost` and returns false when the client is over its limit for this window. */
  take(key: string, cost = 1, now = Date.now()): boolean {
    let entry = this.entries.get(key);
    if (entry && entry.until <= now) { this.entries.delete(key); entry = undefined; }
    if (!entry) {
      while (this.entries.size >= this.capacity) {
        const oldest = this.entries.keys().next().value;
        if (oldest === undefined) break;
        this.entries.delete(oldest);
      }
      entry = { count: 0, until: now + this.windowMs };
      this.entries.set(key, entry);
    }
    if (entry.count + cost > this.limit) return false;
    entry.count += cost;
    return true;
  }

  get size() { return this.entries.size; }
}

/** Counts open long-lived connections per key with a global ceiling. */
export class ConnectionBudget {
  private readonly open = new Map<string, number>();
  private total = 0;

  constructor(private readonly perKey: number, private readonly overall: number) {}

  /** Returns a release function, or null when the key or the process is at its limit. */
  acquire(key: string): (() => void) | null {
    const current = this.open.get(key) ?? 0;
    if (current >= this.perKey || this.total >= this.overall) return null;
    this.open.set(key, current + 1);
    this.total++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.total--;
      const left = (this.open.get(key) ?? 1) - 1;
      if (left <= 0) this.open.delete(key); else this.open.set(key, left);
    };
  }

  get count() { return this.total; }
}

/**
 * IPv6 clients usually control a whole /64, so limits apply to the prefix rather than to
 * each address. IPv4 and IPv4-mapped addresses are used as they are.
 */
export function clientKey(ip: string): string {
  if (isIP(ip) !== 6 || ip.startsWith("::ffff:")) return ip;
  const [head, tail = ""] = ip.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = ip.includes("::") ? [...left, ...Array(8 - left.length - right.length).fill("0"), ...right] : left;
  return `${groups.slice(0, 4).map(group => (group || "0").toLowerCase()).join(":")}::/64`;
}
