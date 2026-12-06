import { openDatabase } from "../../src/db.js";
import assert from "node:assert/strict";
import test from "node:test";
import type { WalletReceipt } from "@paritypilot/domain";
import { DEVNET_MUSDC_MINT, encodeTransactionSignature, PREDICT_PROGRAM_ID } from "@paritypilot/protocol";
import { PrismaClient } from "@prisma/client";
import { Keypair } from "@solana/web3.js";
import { randomBytes, randomUUID } from "node:crypto";
import { readWalletActivity } from "../../src/portfolio/activity.js";
import { PortfolioLedger } from "../../src/portfolio/service.js";

const url = process.env.PARITY_TEST_DATABASE_URL;
const address = () => Keypair.generate().publicKey.toBase58();
const signature = () => encodeTransactionSignature(randomBytes(64));

test("wallet activity orders numeric slots, deduplicates fees and scopes pages and recovery to the signer", { skip: !url }, async () => {
  const db = openDatabase(url!);
  const wallet = address(), other = address(), market = address(), otherMarket = address();
  const receipt = (owner: string, slot: number): WalletReceipt => ({
    wallet: owner, market, slot: slot.toString(), transactionIndex: 0, signature: signature(), cluster: "devnet",
    collateralMint: DEVNET_MUSDC_MINT, programId: PREDICT_PROGRAM_ID, outcome: "success", finality: "finalized",
    walletFeeLamports: "5000", balances: [], trade: null,
  });
  const ledger = new PortfolioLedger(db, DEVNET_MUSDC_MINT);
  try {
    for (let slot = 99; slot <= 124; slot++) await ledger.ingestVerified(receipt(wallet, slot));
    const duplicate = receipt(wallet, 125);
    await ledger.ingestVerified(duplicate);
    await ledger.ingestVerified({ ...duplicate, market: otherMarket });
    const conflict = receipt(wallet, 126);
    await ledger.ingestVerified(conflict);
    await ledger.ingestVerified({ ...conflict, market: otherMarket, walletFeeLamports: "5001" });
    await ledger.ingestVerified(receipt(other, 200));
    const pending = await db.trackedClaimAttempt.create({ data: {
      wallet, market, group: address(), id: randomUUID(), legIndex: 0, signature: signature(), messageHash: "local-test",
      yesMint: address(), noMint: address(), winningSide: "yes", yesBurnMicro: "1", noBurnMicro: "0",
      collateralMicro: "1", feeLamports: "5000", state: "recorded",
    } });

    const first = await readWalletActivity(db, DEVNET_MUSDC_MINT, wallet);
    assert.equal(first.entries.length, 25);
    assert.equal(first.entries[0]?.signature, conflict.signature);
    assert.equal(first.entries[0]?.evidence, "ambiguous");
    assert.equal(first.entries[0]?.walletFeeLamports, null);
    assert.equal(first.entries[1]?.signature, duplicate.signature);
    assert.equal(first.entries[1]?.walletFeeLamports, "5000");
    assert.deepEqual(first.entries[1]?.markets, [market, otherMarket].sort());
    assert.deepEqual(first.unresolvedAttempts.map(item => item.id), [pending.id]);
    assert.equal(first.walletTotals, null);
    assert(first.nextCursor);
    await assert.rejects(readWalletActivity(db, DEVNET_MUSDC_MINT, other, first.nextCursor), /Invalid activity cursor/);
    const second = await readWalletActivity(db, DEVNET_MUSDC_MINT, wallet, first.nextCursor);
    assert.equal(second.nextCursor, null);
    assert.deepEqual(second.entries.map(item => item.slot), ["101", "100", "99"]);
    assert.equal(new Set([...first.entries, ...second.entries].map(item => item.signature)).size, 28);
    const separate = await readWalletActivity(db, DEVNET_MUSDC_MINT, other);
    assert.deepEqual(separate.entries.map(item => item.slot), ["200"]);
    assert.deepEqual(separate.unresolvedAttempts, []);
  } finally {
    await db.trackedClaimAttempt.deleteMany({ where: { wallet } });
    await db.walletReceipt.deleteMany({ where: { wallet: { in: [wallet, other] } } });
    await db.$disconnect();
  }
});
