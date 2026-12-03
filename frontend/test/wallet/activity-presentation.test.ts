import assert from "node:assert/strict";
import test from "node:test";
import type { UnresolvedWalletAttempt, WalletActivityEntry } from "@paritypilot/domain";
import { filterActivity, shortenMarket } from "../../src/wallet/activity-presentation.js";

const entry = (signature: string, type: "buy" | "sell" | "claim"): WalletActivityEntry => ({
  signature, explorerUrl: "https://explorer.solana.com", slot: "10", transactionIndex: 0, markets: ["market"], outcome: "success",
  walletFeeLamports: "5000", trade: type === "claim" ? null : { kind: type, mint: "mint", quantityMicro: "10", collateralMicro: "10" },
  claim: type === "claim" ? { yesMint: "yes", noMint: "no", winningSide: "no", collateralMicro: "10", yesBurnMicro: "0", noBurnMicro: "10" } : null, evidence: "verified",
});
const pending: UnresolvedWalletAttempt[] = [{ id: "attempt", kind: "trade", market: "market", signature: "pending-signature", state: "unknown", legIndex: 0 }];

test("activity filters separate buys, recovery sales, claims and pending attempts", () => {
  const entries = [entry("buy", "buy"), entry("sell", "sell"), entry("claim", "claim")];
  assert.deepEqual(filterActivity(entries, pending, "buys").entries.map(row => row.signature), ["buy"]);
  assert.deepEqual(filterActivity(entries, pending, "recovery").entries.map(row => row.signature), ["sell"]);
  assert.deepEqual(filterActivity(entries, pending, "claims").entries.map(row => row.signature), ["claim"]);
  assert.equal(filterActivity(entries, pending, "pending").pending.length, 1);
  assert.equal(filterActivity(entries, pending, "buys").pending.length, 0);
});

test("market labels fall back to a compact public address", () => {
  assert.equal(shortenMarket("12345678901234567890"), "123456…567890");
  assert.equal(shortenMarket("short"), "short");
});
