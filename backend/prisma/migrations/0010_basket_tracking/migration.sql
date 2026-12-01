CREATE TABLE "WalletBasketChallenge" (
 "id" TEXT PRIMARY KEY, "wallet" TEXT NOT NULL, "bodyHash" TEXT NOT NULL, "audience" TEXT NOT NULL,
 "expiresAt" TIMESTAMP(3) NOT NULL, "consumedAt" TIMESTAMP(3)
);
CREATE INDEX "WalletBasketChallenge_expiresAt_idx" ON "WalletBasketChallenge"("expiresAt");
CREATE TABLE "TrackedBasketPlan" (
 "id" TEXT PRIMARY KEY, "wallet" TEXT NOT NULL, "requestId" TEXT NOT NULL, "groupAddress" TEXT NOT NULL,
 "fingerprint" TEXT NOT NULL, "budgetMicro" TEXT NOT NULL, "legs" TEXT NOT NULL,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "TrackedBasketPlan_wallet_requestId_key" ON "TrackedBasketPlan"("wallet", "requestId");
CREATE INDEX "TrackedBasketPlan_wallet_createdAt_idx" ON "TrackedBasketPlan"("wallet", "createdAt");
CREATE TABLE "TrackedExecutionAttempt" (
 "id" TEXT PRIMARY KEY, "basketId" TEXT NOT NULL REFERENCES "TrackedBasketPlan"("id"), "wallet" TEXT NOT NULL,
 "leg" INTEGER NOT NULL CHECK ("leg" BETWEEN 0 AND 2), "market" TEXT NOT NULL, "mint" TEXT NOT NULL,
 "signature" TEXT NOT NULL, "messageHash" TEXT NOT NULL, "quoteId" TEXT NOT NULL,
 "inputMicro" TEXT NOT NULL, "minimumMicro" TEXT NOT NULL, "state" TEXT NOT NULL, "receiptHash" TEXT,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "TrackedExecutionAttempt_signature_key" ON "TrackedExecutionAttempt"("signature");
CREATE UNIQUE INDEX "TrackedExecutionAttempt_basketId_leg_key" ON "TrackedExecutionAttempt"("basketId", "leg");
CREATE INDEX "TrackedExecutionAttempt_wallet_market_state_idx" ON "TrackedExecutionAttempt"("wallet", "market", "state");
