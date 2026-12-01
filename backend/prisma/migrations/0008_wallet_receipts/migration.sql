CREATE TABLE "WalletReceipt" (
  "wallet" TEXT NOT NULL,
  "signature" TEXT NOT NULL,
  "slot" TEXT NOT NULL,
  "transactionIndex" INTEGER NOT NULL,
  "payload" TEXT NOT NULL,
  "payloadHash" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "WalletReceipt_pkey" PRIMARY KEY ("wallet", "signature")
);
CREATE UNIQUE INDEX "WalletReceipt_wallet_slot_transactionIndex_key" ON "WalletReceipt"("wallet", "slot", "transactionIndex");
