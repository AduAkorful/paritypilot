import { openDatabase } from "../../src/db.js";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { DEVNET_MUSDC_MINT, PREDICT_PROGRAM_ID } from "@paritypilot/protocol";
import type { WalletReceipt } from "@paritypilot/domain";
import { PortfolioLedger } from "../../src/portfolio/service.js";
import { createSkippingDuplicates } from "../../src/db.js";

const url = process.env.PARITY_TEST_DATABASE_URL;

test("one active claim per wallet market survives restart and cannot erase its receipt allocation", { skip: !url }, async () => {
  const db = openDatabase(url!);
  const wallet = randomUUID(), market = randomUUID();
  const attempt = () => ({
    id: randomUUID(), wallet, market, group: "fixture-group", legIndex: 1, signature: randomUUID(),
    messageHash: "fixture-message", yesMint: "yes", noMint: "no", winningSide: "no",
    yesBurnMicro: "2", noBurnMicro: "4", collateralMicro: "4", feeLamports: "5", state: "recorded",
  });
  try {
    const proposals = [attempt(), attempt()];
    const rows = await Promise.all(proposals.map(data => createSkippingDuplicates(row => db.trackedClaimAttempt.create(row), [data])));
    assert.equal(rows.reduce((sum, row) => sum + row.count, 0), 1);
    const reopened = openDatabase(url!);
    try {
      const recorded = await reopened.trackedClaimAttempt.findFirstOrThrow({ where: { wallet, market } });
      await reopened.trackedClaimAttempt.update({ where: { id: recorded.id }, data: { state: "mismatch" } });
      assert.equal((await createSkippingDuplicates(row => reopened.trackedClaimAttempt.create(row), [attempt()])).count, 0);

      const receipt: WalletReceipt = {
        cluster: "devnet", programId: PREDICT_PROGRAM_ID, collateralMint: DEVNET_MUSDC_MINT,
        wallet, market, signature: recorded.signature, slot: "42", transactionIndex: 0, finality: "finalized",
        outcome: "success", trade: null, walletFeeLamports: "5",
        balances: [
          { account: "cash", mint: DEVNET_MUSDC_MINT, decimals: 6, preMicro: "0", postMicro: "4" },
          { account: "yes-account", mint: "yes", decimals: 6, preMicro: "2", postMicro: "0" },
          { account: "no-account", mint: "no", decimals: 6, preMicro: "4", postMicro: "0" },
        ],
      };
      const ledger = new PortfolioLedger(reopened, DEVNET_MUSDC_MINT);
      await ledger.ingestVerified(receipt);
      const verified = { ...receipt, claim: {
        yesMint: "yes", noMint: "no", winningSide: "no" as const, yesBurnMicro: "2", noBurnMicro: "4", collateralMicro: "4",
      } };
      await ledger.ingestVerified(verified);
      await ledger.ingestVerified(receipt);
      const projection = await ledger.read(wallet, market);
      assert.equal(projection.receiptCount, 1);
      assert.equal(projection.activity[0]?.accounting, "supported_claim");
      assert.deepEqual(projection.activity[0]?.allocations.map(a => [a.proceeds?.amount, a.allocatedCost]), [[0n, null], [4n, null]]);
      assert.equal(projection.walletFeeLamports, 5n);

      await reopened.trackedClaimAttempt.update({ where: { id: recorded.id }, data: { state: "reconciled", finalizedSlot: "42" } });
      assert.equal((await createSkippingDuplicates(row => reopened.trackedClaimAttempt.create(row), [attempt()])).count, 1);
    } finally { await reopened.$disconnect(); }
  } finally {
    await db.trackedClaimAttempt.deleteMany({ where: { wallet } });
    await db.walletReceipt.deleteMany({ where: { wallet } });
    await db.$disconnect();
  }
});
