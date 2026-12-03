import test from "node:test";
import assert from "node:assert/strict";
import { commitmentFitsBudget, validTrackingBudget } from "../src/execution-accounting.js";
test("tracking commitments enforce the exact micro-unit budget including previous legs", () => {
  assert.equal(validTrackingBudget("100000000"), true);
  for (const value of ["100000001", "0", "-1", "01", "10.5", "1e6"]) assert.equal(validTrackingBudget(value), false);
  assert.equal(commitmentFitsBudget("10000000", ["3000000", "4000000"], "3000000"), true);
  assert.equal(commitmentFitsBudget("10000000", ["3000000", "4000000"], "3000001"), false);
});
