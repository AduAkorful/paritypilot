import type { CatalogRecord } from "./store.js";
import type { ObservedGroup } from "@paritypilot/domain";

/** Keep approved markets on the fast refresh while active and through settlement finalization. */
export function approvedRefreshTargets(records: readonly CatalogRecord[], nowUnix: number): string[] {
  return records.filter(record => {
    if (record.approvalStatus !== "approved" || !record.observation) return false;
    const group = record.observation;
    if (group.startUnix > nowUnix) return false;
    if (group.endUnix > nowUnix && !group.resolved && group.legs.every(leg => !leg.resolved)) return true;
    return group.endUnix <= nowUnix && group.legs.some(leg => !leg.resolved);
  }).map(record => record.groupAddress);
}

/** Closed or partly resolved markets remain readable for claims but are never quoted for new trades. */
export function isQuoteableGroup(group: ObservedGroup, nowUnix: number): boolean {
  return group.startUnix <= nowUnix && group.endUnix > nowUnix && !group.resolved && group.legs.every(leg => !leg.resolved);
}
