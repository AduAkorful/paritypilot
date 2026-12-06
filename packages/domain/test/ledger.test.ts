import assert from "node:assert/strict";
import test from "node:test";
import { projectWalletLedger, type WalletReceipt } from "../src/ledger.js";
const buy = (signature = "buy", slot = "1"): WalletReceipt => ({ cluster: "devnet", programId: "program", collateralMint: "c", market: "market", signature, wallet: "w", slot, transactionIndex: 0, finality: "finalized", outcome: "success", walletFeeLamports: "5000", balances: [{ account: "cash", mint: "c", decimals: 6, preMicro: "100", postMicro: "90" }, { account: "tokens", mint: "n", decimals: 6, preMicro: "0", postMicro: "20" }], trade: { kind: "buy", mint: "n", quantityMicro: "20", collateralMicro: "10" } });
const sell = (): WalletReceipt => ({ ...buy("sell", "2"), balances: [{ account: "cash", mint: "c", decimals: 6, preMicro: "90", postMicro: "98" }, { account: "tokens", mint: "n", decimals: 6, preMicro: "20", postMicro: "10" }], trade: { kind: "sell", mint: "n", quantityMicro: "10", collateralMicro: "8" } });

test("replays out-of-order receipts into exact FIFO costs and separate SOL fees", () => {
  const p = projectWalletLedger([sell(), buy()], "w", "c");
  assert.equal(p.lots[0]?.quantity.amount, 10n);
  assert.equal(p.lots[0]?.remainingCost?.amount, 5n);
  assert.equal(p.activity[1]?.allocations[0]?.collateralResult?.amount, 3n);
  assert.equal(p.walletFeeLamports, 10000n);
  assert.deepEqual(p.issues, []);
});
test("external ingress has unknown cost and transfers out have unknown proceeds", () => {
  const external = { ...buy(), trade: null };
  const p = projectWalletLedger([external, { ...sell(), trade: null }], "w", "c");
  assert.equal(p.lots[0]?.remainingCost, null);
  assert.equal(p.activity[1]?.allocations[0]?.proceeds, null);
  assert.equal(p.activity[1]?.allocations[0]?.collateralResult, null);
});
test("missing history cannot produce positions or realized results", () => {
  const s = sell(); s.balances[1]!.preMicro = "30"; s.balances[1]!.postMicro = "20";
  const p = projectWalletLedger([buy(), s], "w", "c");
  assert.ok(p.issues.length > 0); assert.deepEqual(p.lots, []);
  assert.equal(p.activity[1]?.allocations.length, 0);
});
test("failed transactions record fees without token changes", () => {
  const failed = buy(); failed.outcome = "failed"; failed.trade = null; failed.balances.forEach(b => b.postMicro = b.preMicro);
  const p = projectWalletLedger([failed], "w", "c");
  assert.equal(p.walletFeeLamports, 5000n); assert.equal(p.lots.length, 0);
  assert.equal(p.activity[0]?.outcome, "failed");
});
test("duplicate receipts, conflicting ordering and false swap deltas are rejected", () => {
  assert.throws(() => projectWalletLedger([buy(), buy()], "w", "c"));
  assert.throws(() => projectWalletLedger([buy(), buy("other")], "w", "c"));
  const invalid = buy(); invalid.trade!.quantityMicro = "999";
  assert.throws(() => projectWalletLedger([invalid], "w", "c"));
});

test("live balances expose untracked holdings without guessing cost, and reject older snapshots", async () => {
  const { reconcileHoldings } = await import("../src/ledger.js");
  const p = projectWalletLedger([buy()], "w", "c");
  const observed = { mint: "n", slot: "2", quantity: { amount: 25n, decimals: 6, symbol: "OUTCOME" } };
  assert.equal(reconcileHoldings(p, [observed], 1n)[0]?.status, "untracked_balance");
  assert.equal(reconcileHoldings(p, [observed], 1n)[0]?.remainingCost, null);
  assert.equal(reconcileHoldings(p, [{ ...observed, slot: "0" }], 1n)[0]?.quantity, null);
});

test("verified claim burns both sides and allocates actual proceeds across basket lots", () => {
  const first = buy("a", "1");
  const second = buy("b", "2");
  second.balances[0]!.preMicro = "90";
  second.balances[0]!.postMicro = "80";
  second.balances[1]!.preMicro = "20";
  second.balances[1]!.postMicro = "40";
  const losing = buy("c", "3");
  losing.balances = [
    { account: "cash", mint: "c", decimals: 6, preMicro: "80", postMicro: "70" },
    { account: "yes-account", mint: "y", decimals: 6, preMicro: "0", postMicro: "20" },
  ];
  losing.trade = { kind: "buy", mint: "y", quantityMicro: "20", collateralMicro: "10" };
  const finalized: WalletReceipt = {
    ...buy("claim", "4"), trade: null,
    balances: [
      { account: "cash", mint: "c", decimals: 6, preMicro: "64", postMicro: "104" },
      { account: "tokens", mint: "n", decimals: 6, preMicro: "40", postMicro: "0" },
      { account: "yes-account", mint: "y", decimals: 6, preMicro: "20", postMicro: "0" },
    ],
    claim: { yesMint: "y", noMint: "n", winningSide: "no", yesBurnMicro: "20", noBurnMicro: "40", collateralMicro: "40" },
  };
  const attribution = [
    { signature: "a", basketId: "basket-a", mint: "n" }, { signature: "b", basketId: "basket-b", mint: "n" },
  ];
  const p = projectWalletLedger([first, second, losing, finalized], "w", "c", attribution);
  assert.deepEqual(p.issues, []);
  assert.deepEqual(p.lots, []);
  assert.deepEqual(p.activity[3]?.allocations.map(a => [a.basketId, a.proceeds?.amount, a.collateralResult?.amount]), [
    [null, 0n, -10n], ["basket-a", 20n, 10n], ["basket-b", 20n, 10n],
  ]);
  assert.throws(() => projectWalletLedger([first, second, losing, { ...finalized, claim: { ...finalized.claim!, collateralMicro: "39" } }], "w", "c", attribution), /Claim does not reconcile/);
});

test("a fee-free exit is a sale that may leave opposite-side tokens at no cost", () => {
  const exit: WalletReceipt = { ...sell(), balances: [...sell().balances, { account: "other", mint: "y", decimals: 6, preMicro: "0", postMicro: "2" }],
    trade: { ...sell().trade!, pairRemainder: { mint: "y", quantityMicro: "2" } } };
  const p = projectWalletLedger([buy(), exit], "w", "c");
  assert.deepEqual(p.issues, []);
  assert.equal(p.activity[1]?.accounting, "supported_swap");
  const left = p.lots.find(lot => lot.mint === "y");
  assert.equal(left?.quantity.amount, 2n);
  assert.equal(left?.remainingCost?.amount, 0n);
  // The remainder must match the receipt, and only a sale can carry one.
  assert.throws(() => projectWalletLedger([buy(), { ...exit, trade: { ...exit.trade!, pairRemainder: { mint: "y", quantityMicro: "3" } } }], "w", "c"));
  assert.throws(() => projectWalletLedger([buy(), { ...exit, trade: { ...sell().trade! } }], "w", "c"));
});
