CREATE TABLE "WalletClaimChallenge" (
    "id" TEXT NOT NULL,
    "wallet" TEXT NOT NULL,
    "bodyHash" TEXT NOT NULL,
    "audience" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    CONSTRAINT "WalletClaimChallenge_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "TrackedClaimAttempt" (
    "id" TEXT NOT NULL,
    "wallet" TEXT NOT NULL,
    "group" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "legIndex" INTEGER NOT NULL,
    "signature" TEXT NOT NULL,
    "messageHash" TEXT NOT NULL,
    "yesMint" TEXT NOT NULL,
    "noMint" TEXT NOT NULL,
    "winningSide" TEXT NOT NULL,
    "yesBurnMicro" TEXT NOT NULL,
    "noBurnMicro" TEXT NOT NULL,
    "collateralMicro" TEXT NOT NULL,
    "feeLamports" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "finalizedSlot" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TrackedClaimAttempt_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "TrackedClaimAttempt_signature_key" ON "TrackedClaimAttempt"("signature");
CREATE INDEX "TrackedClaimAttempt_wallet_market_createdAt_idx" ON "TrackedClaimAttempt"("wallet", "market", "createdAt");
CREATE UNIQUE INDEX "TrackedClaimAttempt_active_wallet_market_key"
  ON "TrackedClaimAttempt"("wallet", "market") WHERE "state" IN ('recorded', 'mismatch');
