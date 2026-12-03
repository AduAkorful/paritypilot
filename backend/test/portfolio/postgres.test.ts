import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import type { WalletReceipt } from "@paritypilot/domain";
import { PortfolioLedger } from "../../src/portfolio/service.js";
const url = process.env.PARITY_TEST_DATABASE_URL;
test("receipts persist once across concurrent workers and replay after restart", { skip: !url && "isolated migrated Postgres required" }, async () => {
  const wallet = randomUUID();
  const a = new PrismaClient({ datasources: { db: { url: url! } } }), b = new PrismaClient({ datasources: { db: { url: url! } } });
  const first = new PortfolioLedger(a, "c"), second = new PortfolioLedger(b, "c");
  const receipt: WalletReceipt = { cluster: "devnet", programId: "GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y", collateralMint: "c", market: "market", wallet, signature: "buy", slot: "20", transactionIndex: 1, finality: "finalized", outcome: "success", walletFeeLamports: "7", balances: [{ account: "cash", mint: "c", decimals: 6, preMicro: "10", postMicro: "5" }, { account: "tokens", mint: "n", decimals: 6, preMicro: "0", postMicro: "8" }], trade: { kind: "buy", mint: "n", quantityMicro: "8", collateralMicro: "5" } };
  try {
    const result = await Promise.all([first.ingestVerified(receipt), second.ingestVerified(receipt)]);
    assert.deepEqual(result.sort(), ["duplicate", "inserted"]);
    const restored = await new PortfolioLedger(b, "c").read(wallet, "market");
    assert.equal(restored.receiptCount, 1); assert.equal(restored.lots[0]?.quantity.amount, 8n); assert.equal(restored.lots[0]?.remainingCost?.amount, 5n);
    await assert.rejects(second.ingestVerified({ ...receipt, walletFeeLamports: "99" }));
    assert.equal((await first.read(wallet, "market")).walletFeeLamports, 7n);
    await second.ingestVerified({ ...receipt, market: "other-market" });
    assert.equal((await first.read(wallet, "market")).receiptCount, 1);
    assert.equal((await first.read(wallet, "other-market")).receiptCount, 1);
    const sale: WalletReceipt = { ...receipt, signature: "sell", slot: "21", balances: [{ account: "cash", mint: "c", decimals: 6, preMicro: "5", postMicro: "9" }, { account: "tokens", mint: "n", decimals: 6, preMicro: "8", postMicro: "4" }], trade: { kind: "sell", mint: "n", quantityMicro: "4", collateralMicro: "4" } };
    await second.ingestVerified(sale);
    const projected = await first.read(wallet, "market");
    assert.equal(projected.lots[0]?.remainingCost?.amount, 3n);
    assert.equal(projected.activity[1]?.allocations[0]?.collateralResult?.amount, 2n);
  } finally { await a.walletReceipt.deleteMany({ where: { wallet } }); await Promise.all([a.$disconnect(), b.$disconnect()]); }
});
