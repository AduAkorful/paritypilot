ALTER TABLE "WalletReceipt" ADD COLUMN "market" TEXT;
UPDATE "WalletReceipt" SET "market" = "payload"::jsonb->>'market';
ALTER TABLE "WalletReceipt" ALTER COLUMN "market" SET NOT NULL;
ALTER TABLE "WalletReceipt" DROP CONSTRAINT "WalletReceipt_pkey";
DROP INDEX "WalletReceipt_wallet_slot_transactionIndex_key";
ALTER TABLE "WalletReceipt" ADD CONSTRAINT "WalletReceipt_pkey" PRIMARY KEY ("wallet", "market", "signature");
CREATE UNIQUE INDEX "WalletReceipt_wallet_market_slot_transactionIndex_key" ON "WalletReceipt"("wallet", "market", "slot", "transactionIndex");
CREATE TABLE "WalletReadChallenge" (
 "id" TEXT PRIMARY KEY, "wallet" TEXT NOT NULL, "bodyHash" TEXT NOT NULL,
 "audience" TEXT NOT NULL, "expiresAt" TIMESTAMP(3) NOT NULL, "consumedAt" TIMESTAMP(3)
);
CREATE INDEX "WalletReadChallenge_expiresAt_idx" ON "WalletReadChallenge"("expiresAt");
CREATE TABLE "WalletHistoryProgress" (
 "wallet" TEXT NOT NULL, "market" TEXT NOT NULL, "version" INTEGER NOT NULL DEFAULT 0,
 "state" TEXT NOT NULL, PRIMARY KEY ("wallet", "market")
);
