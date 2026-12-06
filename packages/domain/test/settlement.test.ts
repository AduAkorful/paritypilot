import assert from "node:assert/strict";
import test from "node:test";
import { classifySettlement, type SettlementSnapshot } from "../src/settlement.js";
const amount = (value: bigint, symbol: string) => ({ amount: value, decimals: 6, symbol });
const base = (): SettlementSnapshot => ({ group: { kind: "normal", winningIndex: 0 }, legIndex: 1, legCount: 3, leg: { resolved: true, winningSide: "no" }, yesBalance: amount(2n, "YES"), noBalance: amount(5n, "NO"), claim: { kind: "none" }, observedAtUnix: 100, minContextSlot: 100n });
const read = (snapshot: SettlementSnapshot) => classifySettlement(snapshot, 105, 10);

test("a resolved leg with winning tokens is only a read-only candidate", () => {
  assert.deepEqual(read(base()), { status: "claim_candidate", estimatedClaim: { amount: 5n, decimals: 6, symbol: "mUSDC" }, claimEnabled: false });
  assert.equal(read({ ...base(), group: { kind: "cancelled" } }).status, "claim_candidate");
});

test("group resolution and leg finalization are distinct", () => {
  assert.equal(read({ ...base(), group: { kind: "pending" }, leg: { resolved: false, winningSide: null } }).status, "pending_resolution");
  assert.equal(read({ ...base(), leg: { resolved: false, winningSide: null } }).status, "pending_finalization");
  assert.equal(read({ ...base(), group: { kind: "pending" } }).status, "inconsistent");
  assert.equal(read({ ...base(), leg: { resolved: true, winningSide: "yes" } }).status, "inconsistent");
  assert.equal(read({ ...base(), group: { kind: "cancelled" }, leg: { resolved: true, winningSide: "yes" } }).status, "inconsistent");
});

test("missing, stale or future reads cannot make a candidate", () => {
  assert.equal(read({ ...base(), yesBalance: null }).status, "data_unavailable");
  assert.equal(read({ ...base(), leg: null }).status, "data_unavailable");
  assert.equal(read({ ...base(), observedAtUnix: 94 }).status, "stale");
  assert.equal(read({ ...base(), observedAtUnix: 106 }).status, "data_unavailable");
  assert.equal(read({ ...base(), noBalance: amount(-1n, "NO") }).status, "data_unavailable");
});

test("unknown or submitted claims suppress duplicate actions", () => {
  assert.equal(read({ ...base(), claim: { kind: "unknown", signature: null } }).status, "claim_unknown");
  assert.equal(read({ ...base(), claim: { kind: "submitted", signature: "sig" } }).status, "claim_submitted");
});

test("already claimed requires a reconciled receipt and balances read no earlier than it", () => {
  const empty = { ...base(), yesBalance: amount(0n, "YES"), noBalance: amount(0n, "NO") };
  assert.equal(read(empty).status, "no_winning_balance");
  assert.equal(read({ ...empty, claim: { kind: "reconciled", signature: "sig", slot: 101n } }).status, "data_unavailable");
  assert.equal(read({ ...empty, claim: { kind: "reconciled", signature: "sig", slot: 99n } }).status, "already_claimed");
  assert.equal(read({ ...base(), claim: { kind: "reconciled", signature: "sig", slot: 99n } }).status, "claim_candidate");
});
