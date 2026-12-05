import assert from "node:assert/strict";
import test from "node:test";
import { gapDirection, gapLabel, gapMeaning, gapSizeLabel, hasVerifiedActivity, shareLabel, sparkSegments, yesSumLabel } from "../../src/lib/parity";

test("parity labels show the YES sum and a signed gap in points", () => {
  assert.equal(yesSumLabel(40_000), "104.0%");
  assert.equal(yesSumLabel(-25_000), "97.5%");
  assert.equal(yesSumLabel(null), "—");
  assert.equal(gapLabel(40_000), "+4.0 pts");
  assert.equal(gapLabel(-2_500), "−0.3 pts");
  assert.equal(gapLabel(200), "0.0 pts");
  assert.equal(gapSizeLabel(-12_345), "1.2 pts");
  assert.equal(gapSizeLabel(null), "—");
});

test("shares never round a rare event to zero or a near-certain one to 100%", () => {
  assert.equal(shareLabel(0), "0%");
  assert.equal(shareLabel(0.004), "<1%");
  assert.equal(shareLabel(0.996), ">99%");
  assert.equal(shareLabel(1), "100%");
  assert.equal(shareLabel(0.42), "42%");
  assert.equal(shareLabel(null), "—");
});

test("gap direction names the basket the gap favours", () => {
  assert.equal(gapDirection(30_000), "over");
  assert.equal(gapDirection(-30_000), "under");
  assert.equal(gapDirection(100), "even");
  assert.equal(gapDirection(undefined), null);
  assert.match(gapMeaning(30_000), /NO basket/);
  assert.match(gapMeaning(-30_000), /YES basket/);
});

test("spark segments break at missing prices and clip extremes", () => {
  const segments = sparkSegments([{ driftPpm: 0 }, { driftPpm: 200_000 }, { driftPpm: null }, { driftPpm: -50_000 }, { driftPpm: 0 }], 40, 20, 100_000);
  assert.deepEqual(segments, ["0.0,10.0 10.0,0.0", "30.0,15.0 40.0,10.0"]);
  assert.deepEqual(sparkSegments([{ driftPpm: 0 }, { driftPpm: null }, { driftPpm: 0 }], 40, 20, 100_000), []);
});

test("the activity strip stays hidden until something real happened", () => {
  assert.equal(hasVerifiedActivity(null), false);
  assert.equal(hasVerifiedActivity({ completedBaskets: 0, swapTransactions: 0 }), false);
  assert.equal(hasVerifiedActivity({ completedBaskets: 0, swapTransactions: 2 }), true);
});
