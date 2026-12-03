import type { UnresolvedWalletAttempt, WalletActivityEntry } from "@paritypilot/domain";

export type ActivityFilter = "all" | "buys" | "recovery" | "claims" | "pending";

export function filterActivity(entries: WalletActivityEntry[], pending: UnresolvedWalletAttempt[], filter: ActivityFilter) {
  if (filter === "pending") return { entries: [], pending };
  const visible = filter === "all" ? entries : entries.filter(entry =>
    filter === "claims" ? entry.claim !== null : filter === "buys" ? entry.trade?.kind === "buy" : entry.trade?.kind === "sell");
  return { entries: visible, pending: filter === "all" ? pending : [] };
}

export function shortenMarket(address: string): string {
  return address.length > 14 ? `${address.slice(0, 6)}…${address.slice(-6)}` : address;
}
