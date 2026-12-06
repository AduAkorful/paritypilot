import type { ApprovalEvent, CatalogRecord, CatalogStore } from "./store.js";

const FLUSH_MS = 30_000;

/**
 * Keeps the catalog in memory in front of a database that sits across a network.
 *
 * A price pass reads and rewrites every listed market every few seconds; against a remote database that is
 * hundreds of round trips a pass. Reads are served from memory, and the price state (observation, quote) is
 * written back at most once per interval. Review state (status, decision version, fingerprint) is never held
 * back: a review writes through at once, because sends check it inside their own database transaction.
 *
 * INVARIANT: one backend process is the only writer of the catalog.
 */
export class CachedCatalogStore implements CatalogStore {
  private groups: Map<string, CatalogRecord> | null = null;
  private loading: Promise<Map<string, CatalogRecord>> | null = null;
  private readonly dirty = new Set<string>();
  private readonly events = new Map<string, ApprovalEvent[]>();
  private flushing: Promise<void> = Promise.resolve();
  private readonly timer: NodeJS.Timeout;

  /** `prices` writes the held-back price state. It must share the connection that records sends: a second writer fails an open send with "database is locked". */
  constructor(private readonly inner: CatalogStore, flushMs = FLUSH_MS, private readonly onError: (error: unknown) => void = () => {},
    private readonly prices: Pick<CatalogStore, "save"> = inner) {
    this.timer = setInterval(() => { void this.flush().catch(this.onError); }, flushMs);
    this.timer.unref();
  }

  private load(): Promise<Map<string, CatalogRecord>> {
    if (this.groups) return Promise.resolve(this.groups);
    this.loading ??= this.inner.list().then(records => {
      this.groups = new Map(records.map(record => [record.groupAddress, record]));
      return this.groups;
    }).finally(() => { this.loading = null; });
    return this.loading;
  }

  async list(): Promise<CatalogRecord[]> {
    const groups = await this.load();
    return structuredClone([...groups.values()].sort((a, b) => a.groupAddress < b.groupAddress ? -1 : a.groupAddress > b.groupAddress ? 1 : 0));
  }

  async get(groupAddress: string): Promise<CatalogRecord | null> {
    return structuredClone((await this.load()).get(groupAddress) ?? null);
  }

  async save(record: CatalogRecord, replaceQuote = false): Promise<void> {
    const groups = await this.load();
    const old = groups.get(record.groupAddress);
    if (!old) {
      // A market seen for the first time is stored at once, so every later check finds its row.
      await this.inner.save(record, replaceQuote);
      const stored = await this.inner.get(record.groupAddress);
      if (stored) groups.set(record.groupAddress, stored);
      return;
    }
    groups.set(record.groupAddress, structuredClone({
      ...record, source: old.source, approvalStatus: old.approvalStatus, approvedFingerprint: old.approvedFingerprint,
      decisionVersion: old.decisionVersion, quote: replaceQuote ? record.quote : old.quote,
    }));
    this.dirty.add(record.groupAddress);
  }

  async saveQuote(record: CatalogRecord): Promise<void> {
    const groups = await this.load();
    const old = groups.get(record.groupAddress);
    if (!old) return;
    groups.set(record.groupAddress, structuredClone({ ...old, quote: record.quote }));
    this.dirty.add(record.groupAddress);
  }

  async saveWithApproval(record: CatalogRecord, event: ApprovalEvent): Promise<void> {
    const groups = await this.load();
    // The review is checked against the stored observation, so the held-back one is written first.
    await this.flush(record.groupAddress);
    try {
      await this.inner.saveWithApproval(record, event);
    } finally {
      const stored = await this.inner.get(record.groupAddress);
      if (stored) groups.set(record.groupAddress, stored); else groups.delete(record.groupAddress);
      this.events.delete(record.groupAddress);
    }
  }

  async appendApproval(event: ApprovalEvent): Promise<void> {
    await this.inner.appendApproval(event);
    this.events.delete(event.groupAddress);
  }

  async approvals(groupAddress: string): Promise<ApprovalEvent[]> {
    let events = this.events.get(groupAddress);
    if (!events) {
      events = await this.inner.approvals(groupAddress);
      this.events.set(groupAddress, events);
    }
    return structuredClone(events);
  }

  /** Writes held-back price state: one market when named, otherwise every changed one. Calls run one after another. */
  flush(only?: string): Promise<void> {
    const run = this.flushing.then(async () => {
      const addresses = only === undefined ? [...this.dirty] : this.dirty.has(only) ? [only] : [];
      for (const address of addresses) {
        const record = this.groups?.get(address);
        this.dirty.delete(address);
        if (!record) continue;
        try { await this.prices.save(record, true); } catch (error) { this.dirty.add(address); throw error; }
      }
    });
    this.flushing = run.catch(() => {});
    return run;
  }

  async close(): Promise<void> {
    clearInterval(this.timer);
    await this.flush();
  }
}
