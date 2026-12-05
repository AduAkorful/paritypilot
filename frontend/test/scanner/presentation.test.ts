import assert from "node:assert/strict";
import test from "node:test";
import { orderByProtectedRanking, topRankedMarket } from "../../src/lib/board-order";
import { formatUtcDateTime, formatUtcShortDateTime, formatUtcTime } from "../../src/lib/time";
import { budgetInputText, budgetMessage, readBudget } from "../../src/lib/rows";
import { shares, signedUsdMicro, usdMicro } from "../../src/lib/money";

const row = (groupAddress: string, protectedSurplusMicro: string | null, lifecycle: "active" | "resolved" = "active") =>
  ({ groupAddress, protectedSurplusMicro, lifecycle });

test("board order follows the protected ranking, then protected surplus with unknown values last", () => {
  const rows = [row("a", null), row("b", "100"), row("c", "-5"), row("d", "900"), row("e", "250")];
  const ordered = orderByProtectedRanking(rows, [row("e", "250"), row("b", "100")]);
  assert.deepEqual(ordered.map(item => item.groupAddress), ["e", "b", "d", "c", "a"]);
});

test("board order without a ranking sorts by protected surplus as bigint", () => {
  const rows = [row("small", "9"), row("huge", "12345678901234567890"), row("none", null), row("mid", "10")];
  assert.deepEqual(orderByProtectedRanking(rows).map(item => item.groupAddress), ["huge", "mid", "small", "none"]);
});

test("board order is stable for equal or missing surplus", () => {
  const rows = [row("x", null), row("y", "5"), row("z", null), row("w", "5")];
  assert.deepEqual(orderByProtectedRanking(rows).map(item => item.groupAddress), ["y", "w", "x", "z"]);
});

test("top market is the first positive open market", () => {
  assert.equal(topRankedMarket([row("a", "0"), row("b", "-1")]), null);
  assert.equal(topRankedMarket([row("a", "3"), row("b", "7"), row("c", "99", "resolved")])?.groupAddress, "b");
  assert.equal(topRankedMarket([row("a", "3"), row("b", "7")], [row("a", "3")])?.groupAddress, "a");
});

test("UTC formatting is locale and time-zone independent", () => {
  const unix = Date.UTC(2026, 11, 5, 0, 3, 9) / 1000;
  assert.equal(formatUtcDateTime(unix), "Dec 5, 2026, 00:03 UTC");
  assert.equal(formatUtcShortDateTime(unix), "Dec 5, 00:03 UTC");
  assert.equal(formatUtcTime(unix), "00:03 UTC");
  assert.equal(formatUtcTime(unix, true), "00:03:09 UTC");
  assert.equal(formatUtcTime(Number.NaN), "Time unavailable");
});

test("budget parsing accepts clearing and states the ceiling neutrally", () => {
  assert.deepEqual(readBudget(""), { ok: false, reason: "empty" });
  assert.deepEqual(readBudget("12.5"), { ok: true, micro: 12_500_000n });
  assert.deepEqual(readBudget("100.0000001"), { ok: false, reason: "decimals" });
  const cap = readBudget("100.000001");
  assert.equal(cap.ok, false);
  if (!cap.ok) assert.equal(budgetMessage(cap.reason), "Baskets are limited to $100.00 on Devnet for now.");
});

test("budget input text avoids floating point", () => {
  assert.equal(budgetInputText(25_000_000n), "25");
  assert.equal(budgetInputText("12500000"), "12.5");
  assert.equal(budgetInputText("100000000"), "100");
  assert.equal(budgetInputText("3"), "0.000003");
  assert.equal(budgetInputText(null), "");
});

test("collateral is shown in dollars and shares are plain counts", () => {
  assert.equal(usdMicro("25000000"), "$25.00");
  assert.equal(signedUsdMicro("-310000"), "−$0.31");
  assert.equal(signedUsdMicro("310000"), "+$0.31");
  assert.equal(shares("1234567"), "1.234567");
  assert.equal(shares("5000000"), "5.00");
  assert.equal(usdMicro("1"), "$0.000001");
  assert.equal(usdMicro("-25000000"), "−$25.00");
  assert.ok(!shares("5000000")!.includes("$"));
});
