import test from "node:test";
import assert from "node:assert/strict";
import { quoteFreshness } from "../../src/wallet/quote-freshness.js";
import { exitEstimateFresh } from "../../src/wallet/portfolio-auth.js";

test("alerts before and after the inclusive expiry second without extending freshness", () => {
  assert.equal(quoteFreshness(100, 105, 102), "fresh");
  assert.equal(quoteFreshness(100, 105, 103), "expiring");
  assert.equal(quoteFreshness(100, 105, 105), "expiring");
  assert.equal(quoteFreshness(100, 105, 106), "expired");
  assert.equal(exitEstimateFresh(100, 105, 105), true);
  assert.equal(exitEstimateFresh(100, 105, 106), false);
});

test("malformed, future and overlong windows fail closed rather than claiming expiry", () => {
  for (const [start, end, now] of [[100, 99, 100], [100, 106, 101], [100, 105, 99], [NaN, 105, 101], [100, 105, NaN]]) {
    assert.equal(quoteFreshness(start, end, now), "invalid");
    assert.equal(exitEstimateFresh(start, end, now), false);
  }
  assert.equal(quoteFreshness(undefined, 105, 101), "invalid");
});
