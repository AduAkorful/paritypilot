CREATE TABLE "WalletAlertPreference" ("wallet" TEXT PRIMARY KEY, "cutoffAlerts" BOOLEAN NOT NULL DEFAULT true, "qualityAlerts" BOOLEAN NOT NULL DEFAULT true, "updatedAt" TIMESTAMP(3) NOT NULL);
CREATE TABLE "WalletAlertPreferenceChallenge" ("id" TEXT PRIMARY KEY, "wallet" TEXT NOT NULL, "bodyHash" TEXT NOT NULL, "audience" TEXT NOT NULL, "expiresAt" TIMESTAMP(3) NOT NULL, "consumedAt" TIMESTAMP(3));
CREATE INDEX "WalletAlertPreferenceChallenge_expiresAt_idx" ON "WalletAlertPreferenceChallenge"("expiresAt");
