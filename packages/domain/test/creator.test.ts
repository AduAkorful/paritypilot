import assert from "node:assert/strict";
import test from "node:test";
import { CREATOR_OVERDUE_SECONDS, creatorBlocksListing, summarizeCreator, summarizeCreators, type CreatorMarket } from "../src/index.js";

const now = 2_000_000;
const day = 86_400;
const market = (overrides: Partial<CreatorMarket> = {}): CreatorMarket => ({ endUnix: now + day, resolved: false, winningLeg: 255, resolvedSeenUnix: null, ...overrides });

test("a creator's record separates winners, cancellations and markets still waiting", () => {
  const record = summarizeCreator("creator", [
    market(),
    market({ endUnix: now - day, resolved: true, winningLeg: 1 }),
    market({ endUnix: now - day, resolved: true, winningLeg: 255 }),
    market({ endUnix: now - 3 * day }),
    market({ endUnix: now - CREATOR_OVERDUE_SECONDS - 1 }),
  ], now);
  assert.deepEqual({ ...record, authority: undefined, asOfUnix: undefined }, {
    authority: undefined, asOfUnix: undefined, created: 5, ended: 4, settled: 1, cancelled: 1, awaiting: 2, overdue: 1,
    longestWaitSeconds: CREATOR_OVERDUE_SECONDS + 1, timedResults: 0, typicalResultSeconds: null,
  });
  assert.equal(creatorBlocksListing(record), false);
});

test("the typical time to a result is the median of observed results only", () => {
  const record = summarizeCreator("creator", [
    market({ endUnix: 100, resolved: true, winningLeg: 0, resolvedSeenUnix: 100 + 3_600 }),
    market({ endUnix: 100, resolved: true, winningLeg: 0, resolvedSeenUnix: 100 + 7_200 }),
    market({ endUnix: 100, resolved: true, winningLeg: 255, resolvedSeenUnix: 100 + 86_400 }),
    market({ endUnix: 100, resolved: true, winningLeg: 2 }),
    // A result seen before the recorded end never produces a negative wait.
  ], now);
  assert.equal(record.timedResults, 3);
  assert.equal(record.typicalResultSeconds, 7_200);
  assert.equal(summarizeCreator("c", [market({ endUnix: 500, resolved: true, winningLeg: 0, resolvedSeenUnix: 400 })], now).typicalResultSeconds, 0);
});

test("a creator with no ended markets has an empty record, and two overdue markets block automatic listing", () => {
  const fresh = summarizeCreator("new", [market()], now);
  assert.equal(fresh.ended, 0);
  assert.equal(fresh.longestWaitSeconds, null);
  assert.equal(creatorBlocksListing(fresh), false);
  const late = { endUnix: now - CREATOR_OVERDUE_SECONDS - 1 };
  const records = summarizeCreators([
    { authority: "slow", ...market(late) }, { authority: "slow", ...market(late) }, { authority: "ok", ...market(late) },
  ], now);
  assert.equal(creatorBlocksListing(records.get("slow")!), true);
  assert.equal(creatorBlocksListing(records.get("ok")!), false);
});
