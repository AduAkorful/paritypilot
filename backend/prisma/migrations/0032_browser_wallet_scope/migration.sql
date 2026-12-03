ALTER TABLE "TrackedBasketPlan" ADD COLUMN "browserScope" TEXT;
CREATE INDEX "TrackedBasketPlan_wallet_browserScope_idx" ON "TrackedBasketPlan"("wallet", "browserScope");
ALTER TABLE "TrackedClaimAttempt" ADD COLUMN "browserScope" TEXT;
