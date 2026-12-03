import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { MarketAccount } from "@pm-amm/sdk";
import { openReadClient } from "../src/groups.js";
import { DEVNET_MUSDC_MINT, PREDICT_PROGRAM_ID } from "../src/network.js";
import { marketState, quoteSwap } from "../src/pm-amm-helpers.js";
const localFixturePath = path.resolve(import.meta.dirname, "../../../.local/test-fixtures/quote-first-swap.json");
const fixture = existsSync(localFixturePath)
 ? JSON.parse(readFileSync(localFixturePath, "utf8")) as Array<{ id:string; snapshotBase64: string; quoteUnix: number; chainAccrualUnix: number; inputMicro: number; outputMicro: number; direction: "usdcToYes" | "usdcToNo" }>
 : [];
const fixtureSkip = fixture.length > 0 ? false : "optional local Devnet quote snapshots are not included in the repository";
const { client } = openReadClient({ cluster: "devnet", rpcUrl: "http://localhost:8899", programId: PREDICT_PROGRAM_ID, collateralMint: DEVNET_MUSDC_MINT });
const market = (row = fixture[0]!) => client.program.coder.accounts.decode("market", Buffer.from(row.snapshotBase64, "base64")) as MarketAccount;
test("accrued quote matches finalized outputs from local market snapshots", { skip: fixtureSkip }, () => {
 for (const row of fixture) {
  const result = quoteSwap(market(row), row.direction, row.inputMicro, row.chainAccrualUnix);
  assert.ok(Math.abs(result.out - row.outputMicro) <= 3, `${row.id}: quote ${result.out} differs from observed ${row.outputMicro}`);
 }
});
test("accrual at or before last update preserves the stored reserves", { skip: fixtureSkip }, () => {
 const m=market(), last=m.lastAccrualTs.toNumber(), a=marketState(m,last), b=marketState(m,last-1);
 assert.equal(a.x,b.x); assert.equal(a.y,b.y);
});
test("no liquidity and resolved markets do not accrue; expired liquid markets release reserves", { skip: fixtureSkip }, () => {
 const original=market(), now=fixture[0]!.chainAccrualUnix;
 const noLiquidity=market(); noLiquidity.totalLpShares = noLiquidity.totalLpShares.sub(noLiquidity.totalLpShares);
 const before=marketState(noLiquidity,noLiquidity.lastAccrualTs.toNumber()), after=marketState(noLiquidity,now);
 assert.equal(after.x,before.x); assert.equal(after.y,before.y);
 const resolved=market(); resolved.resolved=true;
 const rs=marketState(resolved,now), rr=marketState(resolved,resolved.lastAccrualTs.toNumber());
 assert.equal(rs.x,rr.x); assert.equal(rs.y,rr.y);
 const expired=marketState(original,original.endTs.toNumber()); assert.equal(expired.x,0); assert.equal(expired.y,0);
});
test("missing liquidity-share data cannot produce an accrued quote", { skip: fixtureSkip }, () => {
 const incomplete=market(); (incomplete as unknown as { totalLpShares?: unknown }).totalLpShares = undefined;
 assert.throws(() => quoteSwap(incomplete, "usdcToNo", fixture[0]!.inputMicro, fixture[0]!.chainAccrualUnix), /missing liquidity shares/);
});
