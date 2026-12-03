import assert from "node:assert/strict";
import test from "node:test";
import { marketHasSettled } from "../../src/wallet/progress-presentation.js";

test("progress treats resolved and cancelled markets as settled", () => {
  assert.equal(marketHasSettled("resolved"), true);
  assert.equal(marketHasSettled("cancelled"), true);
  assert.equal(marketHasSettled("active"), false);
  assert.equal(marketHasSettled("resolution_pending"), false);
  assert.equal(marketHasSettled("unavailable"), false);
  assert.equal(marketHasSettled(undefined), false);
});
