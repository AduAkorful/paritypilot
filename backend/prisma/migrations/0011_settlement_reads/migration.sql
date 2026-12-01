CREATE TABLE "WalletSettlementChallenge" (
 "id" TEXT PRIMARY KEY, "wallet" TEXT NOT NULL, "bodyHash" TEXT NOT NULL,
 "audience" TEXT NOT NULL, "expiresAt" TIMESTAMP(3) NOT NULL, "consumedAt" TIMESTAMP(3)
);
CREATE INDEX "WalletSettlementChallenge_expiresAt_idx" ON "WalletSettlementChallenge"("expiresAt");
