CREATE TABLE "WalletPushSubscription" (
  "id" TEXT NOT NULL, "wallet" TEXT NOT NULL, "endpoint" TEXT NOT NULL,
  "p256dh" TEXT NOT NULL, "auth" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "WalletPushSubscription_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "WalletPushSubscription_endpoint_key" ON "WalletPushSubscription"("endpoint");
CREATE INDEX "WalletPushSubscription_wallet_idx" ON "WalletPushSubscription"("wallet");
CREATE TABLE "PushDelivery" (
  "id" TEXT NOT NULL, "subscriptionId" TEXT NOT NULL, "eventKey" TEXT NOT NULL,
  "payload" TEXT NOT NULL, "expiresAt" TIMESTAMP(3) NOT NULL,
  "state" TEXT NOT NULL DEFAULT 'pending', "attempts" INTEGER NOT NULL DEFAULT 0,
  "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PushDelivery_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PushDelivery_subscriptionId_eventKey_key" ON "PushDelivery"("subscriptionId", "eventKey");
CREATE INDEX "PushDelivery_state_nextAttemptAt_expiresAt_idx" ON "PushDelivery"("state", "nextAttemptAt", "expiresAt");
