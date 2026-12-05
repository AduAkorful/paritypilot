import assert from "node:assert/strict";
import test from "node:test";
import type { CreatorRecord } from "@paritypilot/domain";
import { creatorHasSettled, creatorSummary, waitLabel } from "../../src/lib/creator";

const record = (overrides: Partial<CreatorRecord>): CreatorRecord => ({
  authority: "creator", asOfUnix: 0, created: 1, ended: 0, settled: 0, cancelled: 0, awaiting: 0, overdue: 0,
  longestWaitSeconds: null, timedResults: 0, typicalResultSeconds: null, ...overrides,
});

test("the creator sentence states the record without softening it", () => {
  assert.match(creatorSummary(record({})), /first market/);
  assert.match(creatorSummary(record({ created: 3 })), /None of this creator's 3 markets has finished/);
  assert.equal(creatorSummary(record({ created: 23, ended: 23, awaiting: 23 })),
    "This creator has not named a result yet: all 23 of their finished markets are still waiting.");
  assert.equal(creatorSummary(record({ created: 65, ended: 65, settled: 29, cancelled: 22, awaiting: 14 })),
    "Of this creator's 65 finished markets, they named a winner in 29, cancelled 22 and left 14 waiting for a result.");
  assert.equal(creatorSummary(record({ created: 3, ended: 3, settled: 3 })),
    "Of this creator's 3 finished markets, they named a winner in 3 and left none waiting.");
});

test("waits are shown in one readable unit and the filter needs a named winner", () => {
  assert.equal(waitLabel(30), "under a minute");
  assert.equal(waitLabel(60), "1 minute");
  assert.equal(waitLabel(5 * 3_600 + 50), "5 hours");
  assert.equal(waitLabel(47 * 3_600), "47 hours");
  assert.equal(waitLabel(9 * 86_400 + 5), "9 days");
  assert.equal(creatorHasSettled(undefined), false);
  assert.equal(creatorHasSettled(record({ ended: 2, cancelled: 2 })), false);
  assert.equal(creatorHasSettled(record({ ended: 2, settled: 1 })), true);
});
