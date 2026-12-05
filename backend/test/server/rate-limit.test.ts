import assert from "node:assert/strict";
import test from "node:test";
import { ConnectionBudget, WindowLimiter, clientKey } from "../../src/rate-limit.js";

test("a full limiter evicts old clients instead of refusing new ones", () => {
  const limiter = new WindowLimiter(2, 60_000, 3);
  for (const key of ["a", "b", "c", "d"]) assert.equal(limiter.take(key, 1, 0), true, key);
  assert.equal(limiter.size, 3);
  assert.equal(limiter.take("d", 1, 0), true);
  assert.equal(limiter.take("d", 1, 0), false, "per-client limit still applies");
  assert.equal(limiter.take("d", 1, 60_001), true, "window resets");
});

test("costs count toward the limit", () => {
  const limiter = new WindowLimiter(10);
  assert.equal(limiter.take("x", 6), true);
  assert.equal(limiter.take("x", 5), false);
  assert.equal(limiter.take("x", 4), true);
});

test("connection budgets cap per key and overall, and release once", () => {
  const budget = new ConnectionBudget(2, 3);
  const a1 = budget.acquire("a"), a2 = budget.acquire("a");
  assert.ok(a1 && a2);
  assert.equal(budget.acquire("a"), null);
  const b1 = budget.acquire("b");
  assert.ok(b1);
  assert.equal(budget.acquire("c"), null, "overall cap");
  a1(); a1();
  assert.equal(budget.count, 2);
  assert.ok(budget.acquire("c"));
});

test("IPv6 clients are grouped by /64", () => {
  assert.equal(clientKey("2001:db8:1:2:aaaa::1"), "2001:db8:1:2::/64");
  assert.equal(clientKey("2001:db8:1:2:bbbb:cccc:dddd:eeee"), "2001:db8:1:2::/64");
  assert.equal(clientKey("2001:db8::1"), "2001:db8:0:0::/64");
  assert.equal(clientKey("203.0.113.9"), "203.0.113.9");
  assert.equal(clientKey("::ffff:203.0.113.9"), "::ffff:203.0.113.9");
});
