import assert from "node:assert/strict";
import test from "node:test";
import type { ScannerRow } from "@paritypilot/domain";
import { AUTOPILOT_DEFAULTS, EMPTY_LEDGER, autopilotSettingsProblem, commit, pickBasket, type AutopilotSettings } from "../../src/lib/autopilot";

const settings: AutopilotSettings = { ...AUTOPILOT_DEFAULTS, basketBudgetMicro: "10000000", totalBudgetMicro: "30000000", marketBudgetMicro: "10000000", minProfitMicro: "100000" };
const row = (name: string, profit: string | null, extra: Partial<ScannerRow> = {}) => ({
  groupAddress: name, name, strategy: "no", lifecycle: "active", approvalStatus: "approved", integrityOk: true, quoteEligible: true,
  budgetMicro: "10000000", protectedSurplusMicro: profit, reviewedBy: "operator", ...extra,
}) as ScannerRow;
const pick = (rows: ScannerRow[], over: Partial<Parameters<typeof pickBasket>[0]> = {}) =>
  pickBasket({ settings, ledger: EMPTY_LEDGER, rows, current: () => true, walletMicro: 50_000_000n, ...over });

test("auto-pilot buys the basket with the highest minimum profit at or above the threshold", () => {
  const result = pick([row("a", "150000"), row("b", "400000"), row("c", "99999")]);
  assert.equal(result.buy?.groupAddress, "b");
  assert.equal(result.buy?.budgetMicro, 10_000_000n);
  assert.deepEqual(result.skipped, []);
});

test("auto-pilot ignores quotes that are stale, ineligible, closed or priced at another amount", () => {
  assert.equal(pick([row("a", "400000")], { current: () => false }).buy, null);
  assert.equal(pick([row("a", "400000", { quoteEligible: false })]).buy, null);
  assert.equal(pick([row("a", "400000", { lifecycle: "resolution_pending" })]).buy, null);
  assert.equal(pick([row("a", "400000", { budgetMicro: "5000000" })]).buy, null);
  assert.equal(pick([row("a", null)]).buy, null);
});

test("auto-pilot only buys the chosen side, and YES only after the cancellation rule is accepted", () => {
  const yes = row("y", "400000", { strategy: "yes" });
  assert.equal(pick([yes]).buy, null);
  const either = pick([yes], { settings: { ...settings, side: "both" } });
  assert.equal(either.buy, null);
  assert.equal(either.skipped[0]?.reason, "side_not_accepted");
  assert.equal(pick([yes], { settings: { ...settings, side: "yes", acceptYesCancellation: true } }).buy?.side, "yes");
});

test("auto-pilot holds back baskets that pass the market filter or a cap, and says why", () => {
  const automatic = row("a", "400000", { reviewedBy: "automatic" });
  assert.equal(pick([automatic], { settings: { ...settings, markets: "reviewed" } }).skipped[0]?.reason, "not_reviewed");
  assert.equal(pick([automatic], { settings: { ...settings, markets: "settled_creators" } }).skipped[0]?.reason, "creator_unsettled");
  const settled = row("s", "400000", { creator: { authority: "x", asOfUnix: 0, created: 2, ended: 1, settled: 1, cancelled: 0, awaiting: 0 } as ScannerRow["creator"] });
  assert.equal(pick([settled], { settings: { ...settings, markets: "settled_creators" } }).buy?.groupAddress, "s");
  const large = { ...settings, basketBudgetMicro: "30000000", marketBudgetMicro: "30000000", totalBudgetMicro: "30000000" };
  assert.equal(pick([row("a", "400000", { reviewedBy: "automatic", budgetMicro: "30000000" })], { settings: large }).skipped[0]?.reason, "basket_limit");
  assert.equal(pick([row("a", "400000")], { ledger: commit(EMPTY_LEDGER, "a", 10_000_000n) }).skipped[0]?.reason, "market_budget");
  const spent = commit(commit(commit(EMPTY_LEDGER, "x", 10_000_000n), "y", 10_000_000n), "z", 10_000_000n);
  assert.equal(pick([row("a", "400000")], { ledger: spent }).skipped[0]?.reason, "total_budget");
  assert.equal(pick([row("a", "400000")], { walletMicro: 9_999_999n }).skipped[0]?.reason, "funds");
});

test("a finished basket releases the part of its budget it did not spend", () => {
  const held = commit(EMPTY_LEDGER, "a", 10_000_000n);
  const after = commit(held, "a", 1_250_000n - 10_000_000n);
  assert.equal(after.committedMicro, 1_250_000n);
  assert.equal(after.byMarket.a, 1_250_000n);
  assert.equal(pick([row("a", "400000")], { ledger: after }).skipped[0]?.reason, "market_budget");
  assert.equal(pick([row("b", "400000")], { ledger: after }).buy?.groupAddress, "b");
});

test("settings are refused unless the caps cover at least one basket", () => {
  assert.equal(autopilotSettingsProblem(settings), null);
  assert.match(autopilotSettingsProblem({ ...settings, totalBudgetMicro: "5000000" }) ?? "", /total budget/);
  assert.match(autopilotSettingsProblem({ ...settings, marketBudgetMicro: "5000000" }) ?? "", /one market/);
  assert.match(autopilotSettingsProblem({ ...settings, minProfitMicro: "0" }) ?? "", /minimum profit/);
  assert.equal(pick([row("a", "400000")], { settings: { ...settings, totalBudgetMicro: "5000000" } }).buy, null);
});
