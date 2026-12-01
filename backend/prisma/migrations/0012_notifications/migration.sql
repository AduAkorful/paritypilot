CREATE TABLE "WalletNotificationChallenge" (
 "id" TEXT PRIMARY KEY, "wallet" TEXT NOT NULL, "bodyHash" TEXT NOT NULL, "audience" TEXT NOT NULL,
 "expiresAt" TIMESTAMP(3) NOT NULL, "consumedAt" TIMESTAMP(3)
);
CREATE INDEX "WalletNotificationChallenge_expiresAt_idx" ON "WalletNotificationChallenge"("expiresAt");
CREATE TABLE "WalletNotification" (
 "id" TEXT PRIMARY KEY, "wallet" TEXT NOT NULL, "eventKey" TEXT NOT NULL, "kind" TEXT NOT NULL,
 "severity" TEXT NOT NULL, "title" TEXT NOT NULL, "message" TEXT NOT NULL, "href" TEXT NOT NULL,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "readAt" TIMESTAMP(3)
);
CREATE UNIQUE INDEX "WalletNotification_wallet_eventKey_key" ON "WalletNotification"("wallet", "eventKey");
CREATE INDEX "WalletNotification_wallet_createdAt_id_idx" ON "WalletNotification"("wallet", "createdAt", "id");
CREATE INDEX "WalletNotification_wallet_readAt_idx" ON "WalletNotification"("wallet", "readAt");
