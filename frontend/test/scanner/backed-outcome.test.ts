import assert from "node:assert/strict";
import test from "node:test";
import { backedOutcome, centsLabel } from "../../src/lib/outcome";

const legs = (...statuses: string[]) => statuses.map(status => ({ status }));

test("a recorded position names the outcome it backs from the legs it left out", () => {
  assert.equal(backedOutcome(legs("reconciled", "reconciled", "reconciled"), "no"), null);
  // NO on the first and third backs the second.
  assert.equal(backedOutcome(legs("reconciled", "skipped", "ready"), "no"), 1);
  // YES on the third backs the third.
  assert.equal(backedOutcome(legs("skipped", "skipped", "reconciled"), "yes"), 2);
  assert.equal(backedOutcome(legs("skipped", "skipped", "ready"), "no"), null);
  assert.equal(backedOutcome(legs("reconciled", "skipped", "ready"), "yes"), null);
});

test("a price per $1 of payout is shown in cents", () => {
  assert.equal(centsLabel("260746"), "26.1¢");
  assert.equal(centsLabel(null), null);
  assert.equal(centsLabel("n/a"), null);
});
