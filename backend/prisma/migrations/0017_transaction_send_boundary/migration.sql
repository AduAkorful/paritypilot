ALTER TABLE "ManualExecutionReservation" ALTER COLUMN "basketId" DROP NOT NULL;

ALTER TABLE "TrackedExecutionAttempt"
  ADD COLUMN "blockhash" TEXT,
  ADD COLUMN "blockhashContextSlot" INTEGER,
  ADD COLUMN "lastValidBlockHeight" INTEGER,
  ADD COLUMN "absenceEvidence" TEXT;

ALTER TABLE "TrackedClaimAttempt"
  ADD COLUMN "blockhash" TEXT,
  ADD COLUMN "blockhashContextSlot" INTEGER,
  ADD COLUMN "lastValidBlockHeight" INTEGER,
  ADD COLUMN "absenceEvidence" TEXT;

DROP INDEX "TrackedExecutionAttempt_basketId_leg_key";
CREATE INDEX "TrackedExecutionAttempt_basketId_leg_idx" ON "TrackedExecutionAttempt"("basketId", "leg");
CREATE UNIQUE INDEX "TrackedExecutionAttempt_active_basket_leg_key"
  ON "TrackedExecutionAttempt"("basketId", "leg")
  WHERE "state" NOT IN ('failed', 'expired_unsent', 'expired_absent');

DROP INDEX "TrackedClaimAttempt_active_wallet_market_key";
CREATE UNIQUE INDEX "TrackedClaimAttempt_active_wallet_market_key"
  ON "TrackedClaimAttempt"("wallet", "market")
  WHERE "state" IN ('prepared_unsent', 'broadcasting', 'recorded', 'submitted', 'unknown', 'mismatch');

INSERT INTO "ManualExecutionReservation" ("wallet", "market", "attemptId")
SELECT "wallet", "market", "id" FROM "TrackedClaimAttempt"
WHERE "state" IN ('recorded', 'mismatch')
ON CONFLICT DO NOTHING;
