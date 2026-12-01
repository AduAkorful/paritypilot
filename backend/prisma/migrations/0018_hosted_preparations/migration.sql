CREATE TABLE "HostedPreparation" (
    "id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "wallet" TEXT NOT NULL,
    "groupAddress" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "basketId" TEXT,
    "leg" INTEGER NOT NULL,
    "messageHash" TEXT NOT NULL,
    "decisionVersion" INTEGER NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "HostedPreparation_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "HostedPreparation_action_leg_createdAt_idx" ON "HostedPreparation"("action", "leg", "createdAt");

ALTER TABLE "TrackedExecutionAttempt" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'buy';
ALTER TABLE "WalletReceipt" ADD COLUMN "protocolFeeMicro" TEXT;
