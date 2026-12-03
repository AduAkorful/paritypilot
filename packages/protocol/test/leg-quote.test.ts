import assert from "node:assert/strict";
import test from "node:test";
import { quoteGroupMarkets, tryQuoteUsdcToNo } from "../src/leg-quote.js";

test("a market that cannot be quoted does not become an eligible basket", () => {
  assert.equal(tryQuoteUsdcToNo({}, 1_000_000n, 1_000), null);
  const quote = quoteGroupMarkets([{}, {}, null], 1_000);
  assert.equal(quote.eligible, false);
  assert.equal(quote.reason, "missing_quote");
  assert.equal(quote.simulated, false);
  assert.equal(quote.solFeeLamports, null);
});

test("the default 1% floor can exclude a marginal positive zero-slippage basket", async () => {
  const { DEFAULT_SLIPPAGE_BPS, evaluateFixedQuotes } = await import("@paritypilot/domain");
  const { minOutput } = await import("../src/pm-amm-helpers.js");
  const output = { out: 101, fee: 0, avgPrice: 101 / 67 };
  const basket = (bps: number) => {
    const leg = { input: 67n, fee: 0n, expectedOutput: 101n, minimumOutput: BigInt(minOutput(output, bps)) };
    return evaluateFixedQuotes([leg, leg, leg], 0n);
  };
  assert.equal(DEFAULT_SLIPPAGE_BPS, 100);
  assert.equal(basket(0).eligible, true);
  assert.equal(basket(DEFAULT_SLIPPAGE_BPS).eligible, false);
});
