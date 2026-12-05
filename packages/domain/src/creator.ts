import { UNRESOLVED_WINNING_LEG } from "./catalog.js";

/** A market left without a result this long after trading ended counts against its creator. */
export const CREATOR_OVERDUE_SECONDS = 7 * 24 * 60 * 60;
/** A creator with this many overdue markets is not listed automatically. */
export const CREATOR_OVERDUE_LIMIT = 2;

/** The onchain facts about one market that say how its creator handled the result. */
export type CreatorMarket = {
  endUnix: number;
  resolved: boolean;
  winningLeg: number;
  /** When this market was first seen resolved, if the change was observed; null for markets already resolved when first read. */
  resolvedSeenUnix: number | null;
};

/** How one creator has handled every market of theirs that was observed on the program. */
export type CreatorRecord = {
  authority: string;
  asOfUnix: number;
  created: number;
  ended: number;
  /** Ended with a winner named. */
  settled: number;
  /** Ended by cancellation: every outcome settled NO. */
  cancelled: number;
  /** Trading ended and the creator has neither named a winner nor cancelled. */
  awaiting: number;
  /** Awaiting for longer than CREATOR_OVERDUE_SECONDS. */
  overdue: number;
  longestWaitSeconds: number | null;
  /** Results whose arrival was observed, and the median time they took after trading ended. */
  timedResults: number;
  typicalResultSeconds: number | null;
};

export function summarizeCreator(authority: string, markets: readonly CreatorMarket[], nowUnix: number): CreatorRecord {
  const record: CreatorRecord = {
    authority, asOfUnix: nowUnix, created: markets.length, ended: 0, settled: 0, cancelled: 0, awaiting: 0, overdue: 0,
    longestWaitSeconds: null, timedResults: 0, typicalResultSeconds: null,
  };
  const waits: number[] = [];
  for (const market of markets) {
    if (market.resolved) {
      record.ended++;
      if (market.winningLeg === UNRESOLVED_WINNING_LEG) record.cancelled++;
      else record.settled++;
      if (market.resolvedSeenUnix !== null) waits.push(Math.max(0, market.resolvedSeenUnix - market.endUnix));
    } else if (market.endUnix <= nowUnix) {
      record.ended++;
      record.awaiting++;
      const wait = nowUnix - market.endUnix;
      if (wait > CREATOR_OVERDUE_SECONDS) record.overdue++;
      if (record.longestWaitSeconds === null || wait > record.longestWaitSeconds) record.longestWaitSeconds = wait;
    }
  }
  if (waits.length > 0) {
    waits.sort((a, b) => a - b);
    const middle = waits.length >> 1;
    record.timedResults = waits.length;
    record.typicalResultSeconds = waits.length % 2 === 1 ? waits[middle]! : Math.floor((waits[middle - 1]! + waits[middle]!) / 2);
  }
  return record;
}

/** Groups markets by creator, so one pass over the catalog serves every market's record. */
export function summarizeCreators(markets: readonly (CreatorMarket & { authority: string })[], nowUnix: number): Map<string, CreatorRecord> {
  const grouped = new Map<string, CreatorMarket[]>();
  for (const market of markets) {
    const list = grouped.get(market.authority);
    if (list) list.push(market); else grouped.set(market.authority, [market]);
  }
  return new Map([...grouped].map(([authority, list]) => [authority, summarizeCreator(authority, list, nowUnix)]));
}

export function creatorBlocksListing(record: Pick<CreatorRecord, "overdue">): boolean {
  return record.overdue >= CREATOR_OVERDUE_LIMIT;
}
