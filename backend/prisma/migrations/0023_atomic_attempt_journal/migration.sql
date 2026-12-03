DROP INDEX "ManualExecutionReservation_basketId_key";
DROP INDEX "ManualExecutionReservation_attemptId_key";
CREATE INDEX "ManualExecutionReservation_basketId_idx" ON "ManualExecutionReservation"("basketId");
CREATE INDEX "ManualExecutionReservation_attemptId_idx" ON "ManualExecutionReservation"("attemptId");
CREATE TABLE "AtomicExecutionAttempt" (
  "id" TEXT NOT NULL, "basketId" TEXT NOT NULL, "wallet" TEXT NOT NULL,
  "signature" TEXT NOT NULL, "messageHash" TEXT NOT NULL, "quoteId" TEXT NOT NULL,
  "state" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AtomicExecutionAttempt_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "AtomicExecutionAttempt_signature_key" ON "AtomicExecutionAttempt"("signature");
CREATE INDEX "AtomicExecutionAttempt_wallet_basketId_state_idx" ON "AtomicExecutionAttempt"("wallet","basketId","state");
CREATE TABLE "AtomicExecutionEffect" (
  "id" TEXT NOT NULL, "attemptId" TEXT NOT NULL, "leg" INTEGER NOT NULL,
  "market" TEXT NOT NULL, "mint" TEXT NOT NULL, "inputMicro" TEXT NOT NULL,
  "minimumMicro" TEXT NOT NULL, "receiptHash" TEXT,
  CONSTRAINT "AtomicExecutionEffect_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "AtomicExecutionEffect_attemptId_fkey" FOREIGN KEY ("attemptId") REFERENCES "AtomicExecutionAttempt"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "AtomicExecutionEffect_attemptId_leg_key" ON "AtomicExecutionEffect"("attemptId","leg");
CREATE INDEX "AtomicExecutionEffect_market_mint_idx" ON "AtomicExecutionEffect"("market","mint");
ALTER TABLE "AtomicExecutionAttempt"
  ADD COLUMN "blockhash" TEXT,
  ADD COLUMN "blockhashContextSlot" INTEGER,
  ADD COLUMN "lastValidBlockHeight" INTEGER,
  ADD COLUMN "expiresAt" TIMESTAMP(3);
