import { groupFingerprint, QUOTE_MAX_AGE_SECONDS, type GroupQuote } from "@paritypilot/domain";
import type { CatalogReadRow } from "@paritypilot/protocol";
import { quoteGroupMarkets } from "@paritypilot/protocol/quotes";
import type { ChainReadResult } from "./chain.js";
import type { CatalogService } from "./service.js";
import type { CatalogRecord } from "./store.js";

/** Reuse actual refresh observations for selected budgets without issuing RPC reads per browser request. */
export class ScannerQuotes {
  private rows = new Map<string, CatalogReadRow>();
  private readonly estimates = new Map<string, GroupQuote>();

  async publish(service: CatalogService, result: Pick<ChainReadResult, "groups" | "rows" | "quotes" | "failedAddresses">, nowUnix: number, complete = true) {
    await service.applyRead(result.groups, nowUnix, false, result.quotes, complete, result.failedAddresses);
    if (complete) this.replace(result.rows);
    else {
      for (const address of result.failedAddresses ?? []) this.rows.delete(address);
      for (const row of result.rows) this.rows.set(row.group.groupAddress, row);
      this.estimates.clear();
    }
  }

  replace(rows: readonly CatalogReadRow[]) {
    this.rows = new Map(rows.map(row => [row.group.groupAddress, row]));
    this.estimates.clear();
  }

  quote(record: CatalogRecord, budget: bigint, nowUnix: number): GroupQuote | null {
    const row = this.rows.get(record.groupAddress);
    const approved = record.approvedFingerprint;
    if (record.approvalStatus !== "approved" || !approved || !row || !record.observation ||
        row.group.slot !== record.observation.slot || row.group.observedAtUnix !== record.observation.observedAtUnix ||
        groupFingerprint(row.group) !== approved) return null;
    const age = nowUnix - row.group.observedAtUnix;
    if (age < 0 || age > QUOTE_MAX_AGE_SECONDS) return null;

    const key = `${record.groupAddress}:${budget}`;
    const existing = this.estimates.get(key);
    if (existing) return existing;
    const quote = { ...quoteGroupMarkets(row.markets, row.group.observedAtUnix, budget), observationSlot: row.group.slot };
    // Bound cache memory even when callers try many custom budgets.
    if (this.estimates.size >= 256) this.estimates.delete(this.estimates.keys().next().value!);
    this.estimates.set(key, quote);
    return quote;
  }
}
