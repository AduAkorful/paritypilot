CREATE TABLE "WalletReadSession" (
  "tokenHash" TEXT NOT NULL PRIMARY KEY,
  "wallet" TEXT NOT NULL,
  "audience" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL
);

CREATE INDEX "WalletReadSession_expiresAt_idx" ON "WalletReadSession"("expiresAt");
