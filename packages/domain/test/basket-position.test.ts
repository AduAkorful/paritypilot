import test from "node:test";
import assert from "node:assert/strict";
import { projectWalletLedger, type WalletReceipt } from "../src/ledger.js";
import { basketPosition } from "../src/basket-position.js";
const buy: WalletReceipt = { cluster: "devnet", programId: "p", collateralMint: "c", market: "m0", signature: "a", wallet: "w", slot: "20", transactionIndex: 0, finality: "finalized", outcome: "success", walletFeeLamports: "1", balances: [{ account: "c", mint: "c", decimals: 6, preMicro: "20", postMicro: "15" }, { account: "n", mint: "n0", decimals: 6, preMicro: "0", postMicro: "8" }], trade: { kind: "buy", mint: "n0", quantityMicro: "8", collateralMicro: "5" } };
test("trusted purchase attribution survives FIFO sales across shared baskets", () => {
  const b: WalletReceipt = { ...buy, signature: "b", slot: "21", balances: [{ ...buy.balances[0]!, preMicro: "15", postMicro: "10" }, { ...buy.balances[1]!, preMicro: "8", postMicro: "16" }] };
  const sell: WalletReceipt = { ...buy, signature: "sale", slot: "22", balances: [{ ...buy.balances[0]!, preMicro: "10", postMicro: "18" }, { ...buy.balances[1]!, preMicro: "16", postMicro: "6" }], trade: { kind: "sell", mint: "n0", quantityMicro: "10", collateralMicro: "8" } };
  const projection = projectWalletLedger([sell, b, buy], "w", "c", [{ signature: "a", basketId: "basket-a", mint: "n0" }, { signature: "b", basketId: "basket-b", mint: "n0" }]);
  assert.equal(projection.lots[0]?.basketId, "basket-b"); assert.equal(projection.lots[0]?.quantity.amount, 6n);
  assert.deepEqual(projection.activity[2]?.allocations.map(a => a.basketId), ["basket-a", "basket-b"]);
  assert.equal(projection.activity[2]?.allocations[0]?.collateralResult?.amount, 1n);
  assert.throws(() => projectWalletLedger([buy], "w", "c", [{ signature: "a", basketId: "wrong", mint: "YES" }]));
});
test("basket exposure uses only attributed lots and refuses unmatched or different-slot holdings", () => {
  const projection = projectWalletLedger([buy], "w", "c", [{ signature: "a", basketId: "basket", mint: "n0" }]);
  const legs = [0, 1, 2].map(i => ({ market: `m${i}`, mint: `n${i}`, projection: i === 0 ? projection : projectWalletLedger([], "w", "c"), throughSlot: 20n, observation: { mint: `n${i}`, slot: "30", quantity: { amount: i === 0 ? 8n : 0n, decimals: 6, symbol: "OUTCOME" } } }));
  const partial = basketPosition("basket", legs);
  assert.equal(partial.exposure.outcomes[0]?.estimatedPayout?.amount, 0n);
  assert.equal(partial.exposure.outcomes[1]?.estimatedPayout?.amount, 8n);
  assert.equal(partial.exposure.remainingCost?.amount, 5n);
  legs[1]!.observation.slot = "31";
  assert.equal(basketPosition("basket", legs).exposure.worstEstimatedPayout, null);
  legs[1]!.observation.slot = "30"; legs[0]!.observation.quantity.amount = 9n;
  assert.equal(basketPosition("basket", legs).holdings[0]?.noTokens, null);
});

test("YES positions use the winner's attributed quantity and preserve unknown balances", () => {
  const projection = projectWalletLedger([buy], "w", "c", [{ signature: "a", basketId: "basket", mint: "n0" }]);
  const legs = [0, 1, 2].map(i => ({ market: `m${i}`, mint: `n${i}`, projection: i === 0 ? projection : projectWalletLedger([], "w", "c"), throughSlot: 20n, observation: { mint: `n${i}`, slot: "30", quantity: { amount: i === 0 ? 8n : 0n, decimals: 6, symbol: "OUTCOME" } } }));
  const position = basketPosition("basket", legs, "yes");
  assert.deepEqual(position.exposure.outcomes.map(row => row.estimatedPayout?.amount), [8n, 0n, 0n]);
  assert.equal(position.exposure.worstEstimatedPayout?.amount, 0n);
  legs[1]!.observation.quantity.amount = 1n;
  const unknown = basketPosition("basket", legs, "yes");
  assert.deepEqual(unknown.exposure.outcomes.map(row => row.estimatedPayout?.amount ?? null), [8n, null, 0n]);
  assert.equal(unknown.exposure.worstEstimatedPayout, null);
});

test("exposure bars preserve unknown outcomes and scale huge integer payouts without precision loss", async () => {
  const { exposureVisualization } = await import("../src/basket-position.js");
  const { calculateBasketExposure } = await import("../src/exposure.js");
  const token = (n: bigint) => ({ amount: n, decimals: 6, symbol: "OUTCOME" });
  const amount = 900719925474099300000n;
  const complete = calculateBasketExposure([{market:"a",noTokens:token(amount),remainingCost:null},{market:"b",noTokens:token(amount),remainingCost:null},{market:"c",noTokens:token(0n),remainingCost:null}]);
  const chart=exposureVisualization(complete);assert.equal(chart.available,true);assert.deepEqual(chart.bars.map(b=>b.widthPercent),[50,50,100]);
  const unknown=calculateBasketExposure([{market:"a",noTokens:null,remainingCost:null},{market:"b",noTokens:token(amount),remainingCost:null},{market:"c",noTokens:token(0n),remainingCost:null}]);
  assert.deepEqual(exposureVisualization(unknown),{available:false,bars:[]});
  const zero=calculateBasketExposure([{market:"a",noTokens:token(0n),remainingCost:null},{market:"b",noTokens:token(0n),remainingCost:null},{market:"c",noTokens:token(0n),remainingCost:null}]);
  assert.deepEqual(exposureVisualization(zero).bars.map(b=>b.widthPercent),[0,0,0]);
});
