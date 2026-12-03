import { DEFAULT_SLIPPAGE_BPS, groupFingerprint, QUOTE_MAX_AGE_SECONDS, type GroupQuote } from "@paritypilot/domain";
import { analyzeMarketSizes, type CatalogReadRow } from "@paritypilot/protocol";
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

  /** The size endpoint uses the same coherent group-and-leg snapshot as scanner quotes. */
  snapshot(address: string): CatalogReadRow | null {
    return this.rows.get(address) ?? null;
  }

  quote(record: CatalogRecord, budget: bigint, nowUnix: number, strategy: "yes" | "no" = "no"): GroupQuote | null {
    const row = this.rows.get(record.groupAddress);
    const approved = record.approvedFingerprint;
    if (record.approvalStatus !== "approved" || !approved || !row || !record.observation ||
        row.group.slot !== record.observation.slot || row.group.observedAtUnix !== record.observation.observedAtUnix ||
        groupFingerprint(row.group) !== approved) return null;
    const age = nowUnix - row.group.observedAtUnix;
    if (age < 0 || age > QUOTE_MAX_AGE_SECONDS) return null;

    const key = `${record.groupAddress}:${budget}:${strategy}`;
    const existing = this.estimates.get(key);
    if (existing) return existing;
    const no = quoteGroupMarkets(row.markets, row.group.observedAtUnix, budget);
    let quote: GroupQuote = { ...no, strategy, observationSlot: row.group.slot };
    if (strategy === "yes") {
      if (row.markets.length !== 3 || row.markets.some(market => !market)) return null;
      const [yes] = analyzeMarketSizes(row.markets, [budget], DEFAULT_SLIPPAGE_BPS, "yes", row.group.observedAtUnix, nowUnix);
      if (!yes) return null;
      const eligible = yes.status === "estimate" && BigInt(yes.protectedSurplusMicro ?? "0") > 0n;
      quote = { ...quote, eligible, reason: eligible ? null : yes.reason ?? "non_positive_surplus",
        sizingCoverage: yes.coverage === "bounded_equal_quantity" ? "bounded" : yes.coverage === "exhaustive_equal_quantity" ? "exhaustive" : null,
        spendMicro: yes.inputMicro ?? null, protectedPayoutMicro: yes.protectedPayoutMicro ?? null,
        protectedSurplusMicro: yes.protectedSurplusMicro ?? null, optimisticSurplusMicro: yes.optimisticSurplusMicro ?? null,
        protectedReturnBps: yes.inputMicro && yes.protectedSurplusMicro ? (BigInt(yes.protectedSurplusMicro) * 10000n / BigInt(yes.inputMicro)).toString() : null };
    }
    // Bound cache memory even when callers try many custom budgets.
    if (this.estimates.size >= 256) this.estimates.delete(this.estimates.keys().next().value!);
    this.estimates.set(key, quote);
    return quote;
  }
}
