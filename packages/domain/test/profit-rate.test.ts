import test from "node:test";
import assert from "node:assert/strict";
import { profitRate } from "../src/profit-rate.js";

const now = 1_800_000_000;
const day = 86_400;

test("profit per day divides the profit by the days until trading closes", () => {
  // $1.20 on $10.00 over 12 days: $0.10 a day, 12% in 12 days, 365% a year.
  assert.deepEqual(profitRate(1_200_000n, 10_000_000n, now + 12 * day, now), { days: 12, perDayMicro: 100_000n, annualisedBps: 36_500n });
  // Part of a day counts as a whole one.
  assert.equal(profitRate(1_200_000n, 10_000_000n, now + 11 * day + 1, now)?.days, 12);
});

test("a market closing within a day counts as one day", () => {
  assert.deepEqual(profitRate(500_000n, 10_000_000n, now + 3_600, now), { days: 1, perDayMicro: 500_000n, annualisedBps: 182_500n });
});

test("a loss keeps its sign and a closed market has no rate", () => {
  assert.equal(profitRate(-600_000n, 10_000_000n, now + 3 * day, now)?.perDayMicro, -200_000n);
  assert.equal(profitRate(1n, 10_000_000n, now, now), null);
  assert.equal(profitRate(1n, 0n, now + day, now), null);
});
