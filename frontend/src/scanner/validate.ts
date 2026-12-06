import { supportedOutcomeCount } from "@paritypilot/domain";
import type { HistoricalClosePrices, ParityReport } from "@paritypilot/domain";

/** Shape checks shared by the browser reads and the server-side first load, so both accept exactly the same responses. */
export function validParityReport(result: unknown): result is ParityReport {
  const report = result as ParityReport | null;
  return Boolean(report) && Number.isSafeInteger(report!.asOfUnix) && Array.isArray(report!.markets) && /^\d+$/.test(report!.budgetMicro ?? "");
}

export function validRecordedPrices(prices: unknown, groups: readonly string[]): prices is HistoricalClosePrices[] {
  return Array.isArray(prices) && prices.length === groups.length &&
    !(prices as HistoricalClosePrices[]).some((item, index) => item.groupAddress !== groups[index] || !Number.isSafeInteger(item.cutoffUnix) ||
      (item.price !== null && (!Number.isSafeInteger(item.price.observedAtUnix) || !/^\d+$/.test(item.price.slot) ||
        !supportedOutcomeCount(item.price.outcomeLabels.length) || item.price.yesPrices.length !== item.price.outcomeLabels.length || item.price.yesPrices.some(value => !Number.isFinite(value) || value < 0 || value > 1))));
}
