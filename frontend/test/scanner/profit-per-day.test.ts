import assert from "node:assert/strict";
import test from "node:test";
import { orderByProfitPerDay, rowProfitRate } from "../../src/lib/board-order";

const now = 1_800_000_000, day = 86_400;
const row = (name: string, profit: string | null, days: number) => ({ name, protectedSurplusMicro: profit, spendMicro: "10000000", endUnix: now + days * day });

test("the board can rank by minimum profit per day instead of total profit", () => {
  // The larger total profit takes thirty days; the smaller one is earned in two.
  const rows = [row("slow", "1500000", 30), row("unpriced", null, 1), row("fast", "400000", 2)];
  assert.deepEqual(orderByProfitPerDay(rows, now).map(item => item.name), ["fast", "slow", "unpriced"]);
  assert.equal(rowProfitRate(rows[0]!, now)?.perDayMicro, 50_000n);
  assert.equal(rowProfitRate(rows[2]!, now)?.perDayMicro, 200_000n);
});
