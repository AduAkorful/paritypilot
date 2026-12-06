import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { MarketAccount } from "@pm-amm/sdk";
import { openReadClient } from "../src/groups.js";
import { DEVNET_MUSDC_MINT, PREDICT_PROGRAM_ID } from "../src/network.js";
import { quoteSwap } from "../src/pm-amm-helpers.js";
import { PAIR_EXIT_MARGIN_BPS, quotePairExit } from "../src/pair-exit.js";
const localFixturePath = path.resolve(import.meta.dirname, "../../../.local/test-fixtures/quote-first-swap.json");
const fixture = existsSync(localFixturePath)
 ? JSON.parse(readFileSync(localFixturePath, "utf8")) as Array<{ id:string; snapshotBase64: string; quoteUnix: number; chainAccrualUnix: number; inputMicro: number; outputMicro: number; direction: "usdcToYes" | "usdcToNo" }>
 : [];
const fixtureSkip = fixture.length > 0 ? false : "optional local Devnet quote snapshots are not included in the repository";
const { client } = openReadClient({ cluster: "devnet", rpcUrl: "http://localhost:8899", programId: PREDICT_PROGRAM_ID, collateralMint: DEVNET_MUSDC_MINT });
const market = (row = fixture[0]!) => client.program.coder.accounts.decode("market", Buffer.from(row.snapshotBase64, "base64")) as MarketAccount;

test("a fee-free exit uses every token, is covered by its swap with head room, and returns more than a sale", { skip: fixtureSkip }, () => {
  const row = fixture[0]!, account = market(row), now = row.chainAccrualUnix;
  for (const side of ["yes", "no"] as const) for (const quantity of [2_000_000, 17_741_600]) {
    const quote = quotePairExit(account, side, quantity, now);
    assert.ok(quote, `${side} ${quantity}`);
    assert.equal(quote.swapInMicro + quote.pairsMicro, quantity);
    const swapped = quoteSwap(account, side === "yes" ? "yesToNo" : "noToYes", quote.swapInMicro, now).out;
    assert.ok(Math.floor((swapped * (10_000 - PAIR_EXIT_MARGIN_BPS)) / 10_000) >= quote.pairsMicro);
    // One token less swapped would not be covered: the split is the smallest swap that works.
    const less = quoteSwap(account, side === "yes" ? "yesToNo" : "noToYes", quote.swapInMicro - 1, now).out;
    assert.ok(Math.floor((less * (10_000 - PAIR_EXIT_MARGIN_BPS)) / 10_000) < quote.pairsMicro + 1);
    assert.equal(quote.saleOutMicro, quoteSwap(account, side === "yes" ? "yesToUsdc" : "noToUsdc", quantity, now).out);
    assert.ok(quote.pairsMicro > quote.saleOutMicro);
  }
});

test("a holding too small to split has no fee-free exit", { skip: fixtureSkip }, () => {
  const row = fixture[0]!;
  assert.equal(quotePairExit(market(row), "yes", 1, row.chainAccrualUnix), null);
  assert.equal(quotePairExit(market(row), "yes", 0, row.chainAccrualUnix), null);
});
