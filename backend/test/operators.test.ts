import assert from "node:assert/strict";
import test from "node:test";
import { isOperator } from "../src/operators.js";

test("operator allowlist matches full public keys", () => {
  const env = { OPERATOR_PUBKEYS: "Alpha, Beta" };
  assert.equal(isOperator("Alpha", env), true);
  assert.equal(isOperator("Beta", env), true);
  assert.equal(isOperator("Gamma", env), false);
});
