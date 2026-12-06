import { supportedOutcomeCount } from "@paritypilot/domain";
import { DEFAULT_BUDGET_MICRO, DEFAULT_SLIPPAGE_BPS, groupFingerprint, QUOTE_MAX_AGE_SECONDS, type GroupQuote } from "@paritypilot/domain";
import { analyzeMarketSizes, type CatalogReadRow } from "@paritypilot/protocol";
import { quoteGroupMarkets } from "@paritypilot/protocol/quotes";
import type { ChainReadResult } from "./chain.js";
import type { CatalogService } from "./service.js";
import type { CatalogRecord } from "./store.js";

/** Reuse actual refresh observations for selected budgets without issuing RPC reads per browser request. */
export class ScannerQuotes {
  private rows = new Map<string, CatalogReadRow>();
  private readonly estimates = new Map<string, GroupQuote>();

  async publish(service: CatalogService, result: Pick<ChainReadResult, "groups" | "rows" | "quotes" | "failedAddresses">, nowUnix: number, complete = true, keep: ReadonlySet<string> = new Set()) {
    await service.applyRead(result.groups, nowUnix, false, result.quotes, complete, result.failedAddresses?.filter(address => !keep.has(address)), keep);
    if (complete) {
      // Markets on the fast refresh keep their newer snapshot; a slow full read never replaces it.
      const kept = [...this.rows.values()].filter(row => keep.has(row.group.groupAddress));
      this.rows = new Map([...result.rows.filter(row => !keep.has(row.group.groupAddress)), ...kept].map(row => [row.group.groupAddress, row]));
      for (const key of this.estimates.keys()) if (!keep.has(key.slice(0, key.indexOf(":")))) this.estimates.delete(key);
    }
    else {
      for (const address of result.failedAddresses ?? []) this.rows.delete(address);
      for (const row of result.rows) this.rows.set(row.group.groupAddress, row);
      // Only the markets in this read have a new observation; the others keep their priced estimates.
      const changed = new Set([...(result.failedAddresses ?? []), ...result.rows.map(row => row.group.groupAddress)]);
      for (const key of this.estimates.keys()) if (changed.has(key.slice(0, key.indexOf(":")))) this.estimates.delete(key);
    }
    // The read already priced each market's NO basket at the default amount from this same snapshot, which is
    // what most pages ask for first. Keeping it saves pricing every market a second time on each pass.
    const read = new Set(result.rows.map(row => row.group.groupAddress));
    for (const { groupAddress, quote } of result.quotes) {
      if (read.has(groupAddress) && !keep.has(groupAddress) && quote.budgetMicro === DEFAULT_BUDGET_MICRO.toString()) this.estimates.set(`${groupAddress}:${DEFAULT_BUDGET_MICRO}:no`, { ...quote, strategy: "no" });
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
    // The snapshot only has to be the approved market. Requiring it to equal the stored observation to the slot
    // dropped every quote for the moment a new read was being written.
    if (record.approvalStatus !== "approved" || !approved || !row || !record.observation ||
        groupFingerprint(row.group) !== approved) return null;
    const age = nowUnix - row.group.observedAtUnix;
    // The last observed quote stays readable however old it is; callers label it by age. A buy never relies on
    // it: preparing one reads the chain again.
    if (age < 0) return null;

    const key = `${record.groupAddress}:${budget}:${strategy}`;
    const existing = this.estimates.get(key);
    if (existing) return existing;
    const no = quoteGroupMarkets(row.markets, row.group.observedAtUnix, budget);
    let quote: GroupQuote = { ...no, strategy, observationSlot: row.group.slot };
    if (strategy === "yes") {
      if (!supportedOutcomeCount(row.markets.length) || row.markets.some(market => !market)) return null;
      const [yes] = analyzeMarketSizes(row.markets, [budget], DEFAULT_SLIPPAGE_BPS, "yes", row.group.observedAtUnix, Math.min(nowUnix, row.group.observedAtUnix + QUOTE_MAX_AGE_SECONDS));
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
