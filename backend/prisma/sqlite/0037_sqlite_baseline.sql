-- The whole schema for SQLite (Turso). It replaces the Postgres migrations 0001 to 0036, which stay in
-- prisma/migrations as the record of how the schema was reached.
-- CreateTable
CREATE TABLE "CatalogGroup" (
    "groupAddress" TEXT NOT NULL PRIMARY KEY,
    "programId" TEXT NOT NULL,
    "authority" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "outcomeLabels" TEXT NOT NULL,
    "legAddresses" TEXT NOT NULL,
    "startUnix" INTEGER NOT NULL,
    "endUnix" INTEGER NOT NULL,
    "source" TEXT NOT NULL,
    "approvalStatus" TEXT NOT NULL,
    "approvedFingerprint" TEXT,
    "decisionVersion" INTEGER NOT NULL DEFAULT 0,
    "observation" TEXT,
    "latest" TEXT,
    "quote" TEXT,
    "updatedAtUnix" INTEGER NOT NULL,
    "resolvedSeenUnix" INTEGER
);

-- CreateTable
CREATE TABLE "ApprovalEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "groupAddress" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "atUnix" INTEGER NOT NULL,
    "previousStatus" TEXT NOT NULL,
    "newStatus" TEXT NOT NULL,
    "rulesNote" TEXT NOT NULL,
    "riskNote" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "reviewEvidence" TEXT
);

-- CreateTable
CREATE TABLE "ManualBasket" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "wallet" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "state" TEXT NOT NULL,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "ManualExecutionReservation" (
    "wallet" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "basketId" TEXT,
    "attemptId" TEXT NOT NULL,

    PRIMARY KEY ("wallet", "market")
);

-- CreateTable
CREATE TABLE "AtomicExecutionAttempt" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "basketId" TEXT NOT NULL,
    "wallet" TEXT NOT NULL,
    "signature" TEXT NOT NULL,
    "messageHash" TEXT NOT NULL,
    "quoteId" TEXT NOT NULL,
    "decisionVersion" INTEGER NOT NULL,
    "state" TEXT NOT NULL,
    "selling" BOOLEAN NOT NULL DEFAULT false,
    "blockhash" TEXT,
    "blockhashContextSlot" INTEGER,
    "lastValidBlockHeight" INTEGER,
    "expiresAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "AtomicExecutionEffect" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "attemptId" TEXT NOT NULL,
    "leg" INTEGER NOT NULL,
    "market" TEXT NOT NULL,
    "mint" TEXT NOT NULL,
    "inputMicro" TEXT NOT NULL,
    "minimumMicro" TEXT NOT NULL,
    "receiptHash" TEXT,
    CONSTRAINT "AtomicExecutionEffect_attemptId_fkey" FOREIGN KEY ("attemptId") REFERENCES "AtomicExecutionAttempt" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "OperatorChallenge" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "operator" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "bodyHash" TEXT NOT NULL,
    "audience" TEXT NOT NULL,
    "cluster" TEXT NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "consumedAt" DATETIME
);

-- CreateTable
CREATE TABLE "WalletReceipt" (
    "market" TEXT NOT NULL,
    "wallet" TEXT NOT NULL,
    "signature" TEXT NOT NULL,
    "slot" TEXT NOT NULL,
    "transactionIndex" INTEGER NOT NULL,
    "payload" TEXT NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "protocolFeeMicro" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,

    PRIMARY KEY ("wallet", "market", "signature")
);

-- CreateTable
CREATE TABLE "WalletReadChallenge" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "wallet" TEXT NOT NULL,
    "bodyHash" TEXT NOT NULL,
    "audience" TEXT NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "consumedAt" DATETIME
);

-- CreateTable
CREATE TABLE "WalletReadSession" (
    "tokenHash" TEXT NOT NULL PRIMARY KEY,
    "wallet" TEXT NOT NULL,
    "audience" TEXT NOT NULL,
    "expiresAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "WalletHistoryProgress" (
    "wallet" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "state" TEXT NOT NULL,

    PRIMARY KEY ("wallet", "market")
);

-- CreateTable
CREATE TABLE "WalletBasketChallenge" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "wallet" TEXT NOT NULL,
    "bodyHash" TEXT NOT NULL,
    "audience" TEXT NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "consumedAt" DATETIME
);

-- CreateTable
CREATE TABLE "TrackedBasketPlan" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "wallet" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "groupAddress" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "budgetMicro" TEXT NOT NULL,
    "strategy" TEXT NOT NULL DEFAULT 'no',
    "yesRiskReviewVersion" INTEGER,
    "browserScope" TEXT,
    "legs" TEXT NOT NULL,
    "targetLeg" INTEGER,
    "minWinPayoutMicro" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TrackedBasketPlan_strategy_risk_check" CHECK (("strategy" = 'no' AND "yesRiskReviewVersion" IS NULL) OR ("strategy" = 'yes' AND "yesRiskReviewVersion" IS NOT NULL))
);

-- CreateTable
CREATE TABLE "TrackedExecutionAttempt" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "basketId" TEXT NOT NULL,
    "wallet" TEXT NOT NULL,
    "leg" INTEGER NOT NULL,
    "market" TEXT NOT NULL,
    "mint" TEXT NOT NULL,
    "signature" TEXT NOT NULL,
    "messageHash" TEXT NOT NULL,
    "quoteId" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'buy',
    "inputMicro" TEXT NOT NULL,
    "minimumMicro" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "receiptHash" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "blockhash" TEXT,
    "blockhashContextSlot" INTEGER,
    "lastValidBlockHeight" INTEGER,
    "absenceEvidence" TEXT,
    CONSTRAINT "TrackedExecutionAttempt_basketId_fkey" FOREIGN KEY ("basketId") REFERENCES "TrackedBasketPlan" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "TrackedExecutionAttempt_leg_check" CHECK ("leg" BETWEEN 0 AND 7)
);

-- CreateTable
CREATE TABLE "WalletSettlementChallenge" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "wallet" TEXT NOT NULL,
    "bodyHash" TEXT NOT NULL,
    "audience" TEXT NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "consumedAt" DATETIME
);

-- CreateTable
CREATE TABLE "WalletNotificationChallenge" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "wallet" TEXT NOT NULL,
    "bodyHash" TEXT NOT NULL,
    "audience" TEXT NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "consumedAt" DATETIME
);

-- CreateTable
CREATE TABLE "WalletNotification" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "wallet" TEXT NOT NULL,
    "eventKey" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "href" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "readAt" DATETIME
);

-- CreateTable
CREATE TABLE "MarketObservation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "groupAddress" TEXT NOT NULL,
    "observedAtUnix" INTEGER NOT NULL,
    "bucketUnix" INTEGER NOT NULL,
    "slot" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "payload" TEXT NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "quoteSnapshot" TEXT,
    "quoteSnapshotHash" TEXT,
    CONSTRAINT "MarketObservation_quote_snapshot_pair" CHECK (("quoteSnapshot" IS NULL) = ("quoteSnapshotHash" IS NULL))
);

-- CreateTable
CREATE TABLE "ActivityClassification" (
    "wallet" TEXT NOT NULL PRIMARY KEY,
    "category" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "ActivityClassificationEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "wallet" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "WalletAlertPreference" (
    "wallet" TEXT NOT NULL PRIMARY KEY,
    "cutoffAlerts" BOOLEAN NOT NULL DEFAULT true,
    "qualityAlerts" BOOLEAN NOT NULL DEFAULT true,
    "opportunityBudgetMicro" TEXT,
    "opportunityStrategy" TEXT NOT NULL DEFAULT 'no',
    "minimumSurplusMicro" TEXT,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "WalletAlertPreference_opportunity_rule_check" CHECK (
        CASE
            WHEN "opportunityBudgetMicro" IS NULL THEN "minimumSurplusMicro" IS NULL
            WHEN "minimumSurplusMicro" IS NULL THEN 0
            -- Digits only, no leading zero on the budget, at most nine digits: the same rule the Postgres pattern stated.
            WHEN "opportunityBudgetMicro" NOT GLOB '*[^0-9]*' AND "opportunityBudgetMicro" GLOB '[1-9]*' AND length("opportunityBudgetMicro") <= 9
                AND "minimumSurplusMicro" NOT GLOB '*[^0-9]*' AND length("minimumSurplusMicro") BETWEEN 1 AND 9
              THEN CAST("opportunityBudgetMicro" AS INTEGER) BETWEEN 3 AND 100000000
                AND CAST("minimumSurplusMicro" AS INTEGER) > 0
                AND CAST("minimumSurplusMicro" AS INTEGER) < CAST("opportunityBudgetMicro" AS INTEGER)
            ELSE 0
        END),
    CONSTRAINT "WalletAlertPreference_strategy_check" CHECK ("opportunityStrategy" IN ('yes', 'no', 'both'))
);

-- CreateTable
CREATE TABLE "OpportunityAlertState" (
    "wallet" TEXT NOT NULL,
    "groupAddress" TEXT NOT NULL,
    "budgetMicro" TEXT NOT NULL,
    "armed" BOOLEAN NOT NULL DEFAULT true,
    "updatedAt" DATETIME NOT NULL,

    PRIMARY KEY ("wallet", "groupAddress", "budgetMicro")
);

-- CreateTable
CREATE TABLE "WalletPushSubscription" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "wallet" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL,
    "p256dh" TEXT NOT NULL,
    "auth" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "PushDelivery" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "subscriptionId" TEXT NOT NULL,
    "eventKey" TEXT NOT NULL,
    "payload" TEXT NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leaseUntil" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "WalletAlertPreferenceChallenge" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "wallet" TEXT NOT NULL,
    "bodyHash" TEXT NOT NULL,
    "audience" TEXT NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "consumedAt" DATETIME
);

-- CreateTable
CREATE TABLE "WalletClaimChallenge" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "wallet" TEXT NOT NULL,
    "bodyHash" TEXT NOT NULL,
    "audience" TEXT NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "consumedAt" DATETIME
);

-- CreateTable
CREATE TABLE "TrackedClaimAttempt" (
    "browserScope" TEXT,
    "id" TEXT NOT NULL PRIMARY KEY,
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
    "blockhash" TEXT,
    "blockhashContextSlot" INTEGER,
    "lastValidBlockHeight" INTEGER,
    "absenceEvidence" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "HostedPreparation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "action" TEXT NOT NULL,
    "wallet" TEXT NOT NULL,
    "groupAddress" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "basketId" TEXT,
    "leg" INTEGER NOT NULL,
    "messageHash" TEXT NOT NULL,
    "decisionVersion" INTEGER NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "details" TEXT
);

-- CreateIndex
CREATE INDEX "ManualBasket_wallet_idx" ON "ManualBasket"("wallet");

-- CreateIndex
CREATE UNIQUE INDEX "AtomicExecutionAttempt_signature_key" ON "AtomicExecutionAttempt"("signature");

-- CreateIndex
CREATE INDEX "AtomicExecutionAttempt_wallet_basketId_state_idx" ON "AtomicExecutionAttempt"("wallet", "basketId", "state");

-- CreateIndex
CREATE INDEX "AtomicExecutionEffect_market_mint_idx" ON "AtomicExecutionEffect"("market", "mint");

-- CreateIndex
CREATE UNIQUE INDEX "AtomicExecutionEffect_attemptId_leg_key" ON "AtomicExecutionEffect"("attemptId", "leg");

-- CreateIndex
CREATE INDEX "OperatorChallenge_expiresAt_idx" ON "OperatorChallenge"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "WalletReceipt_wallet_market_slot_transactionIndex_key" ON "WalletReceipt"("wallet", "market", "slot", "transactionIndex");

-- CreateIndex
CREATE INDEX "WalletReadChallenge_expiresAt_idx" ON "WalletReadChallenge"("expiresAt");

-- CreateIndex
CREATE INDEX "WalletReadSession_expiresAt_idx" ON "WalletReadSession"("expiresAt");

-- CreateIndex
CREATE INDEX "WalletBasketChallenge_expiresAt_idx" ON "WalletBasketChallenge"("expiresAt");

-- CreateIndex
CREATE INDEX "TrackedBasketPlan_wallet_createdAt_idx" ON "TrackedBasketPlan"("wallet", "createdAt");

-- CreateIndex
CREATE INDEX "TrackedBasketPlan_wallet_browserScope_idx" ON "TrackedBasketPlan"("wallet", "browserScope");

-- CreateIndex
CREATE UNIQUE INDEX "TrackedBasketPlan_wallet_requestId_key" ON "TrackedBasketPlan"("wallet", "requestId");

-- CreateIndex
CREATE INDEX "TrackedExecutionAttempt_basketId_leg_idx" ON "TrackedExecutionAttempt"("basketId", "leg");

-- CreateIndex
CREATE INDEX "TrackedExecutionAttempt_wallet_market_state_idx" ON "TrackedExecutionAttempt"("wallet", "market", "state");

-- CreateIndex
CREATE INDEX "WalletSettlementChallenge_expiresAt_idx" ON "WalletSettlementChallenge"("expiresAt");

-- CreateIndex
CREATE INDEX "WalletNotificationChallenge_expiresAt_idx" ON "WalletNotificationChallenge"("expiresAt");

-- CreateIndex
CREATE INDEX "WalletNotification_wallet_createdAt_id_idx" ON "WalletNotification"("wallet", "createdAt", "id");

-- CreateIndex
CREATE INDEX "WalletNotification_wallet_readAt_idx" ON "WalletNotification"("wallet", "readAt");

-- CreateIndex
CREATE UNIQUE INDEX "WalletNotification_wallet_eventKey_key" ON "WalletNotification"("wallet", "eventKey");

-- CreateIndex
CREATE INDEX "MarketObservation_groupAddress_observedAtUnix_idx" ON "MarketObservation"("groupAddress", "observedAtUnix");

-- CreateIndex
CREATE INDEX "MarketObservation_observedAtUnix_idx" ON "MarketObservation"("observedAtUnix");

-- CreateIndex
CREATE UNIQUE INDEX "MarketObservation_groupAddress_bucketUnix_key" ON "MarketObservation"("groupAddress", "bucketUnix");

-- CreateIndex
CREATE INDEX "ActivityClassificationEvent_wallet_at_idx" ON "ActivityClassificationEvent"("wallet", "at");

-- CreateIndex
CREATE UNIQUE INDEX "WalletPushSubscription_endpoint_key" ON "WalletPushSubscription"("endpoint");

-- CreateIndex
CREATE INDEX "WalletPushSubscription_wallet_idx" ON "WalletPushSubscription"("wallet");

-- CreateIndex
CREATE INDEX "PushDelivery_state_nextAttemptAt_expiresAt_idx" ON "PushDelivery"("state", "nextAttemptAt", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "PushDelivery_subscriptionId_eventKey_key" ON "PushDelivery"("subscriptionId", "eventKey");

-- CreateIndex
CREATE INDEX "WalletAlertPreferenceChallenge_expiresAt_idx" ON "WalletAlertPreferenceChallenge"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "TrackedClaimAttempt_signature_key" ON "TrackedClaimAttempt"("signature");

-- CreateIndex
CREATE INDEX "TrackedClaimAttempt_wallet_market_createdAt_idx" ON "TrackedClaimAttempt"("wallet", "market", "createdAt");

-- CreateIndex
CREATE INDEX "HostedPreparation_action_leg_createdAt_idx" ON "HostedPreparation"("action", "leg", "createdAt");


-- One live attempt per basket leg and per wallet market: rules Prisma's schema cannot state.
CREATE UNIQUE INDEX "TrackedClaimAttempt_active_wallet_market_key" ON "TrackedClaimAttempt"("wallet", "market")
  WHERE "state" IN ('prepared_unsent', 'broadcasting', 'recorded', 'submitted', 'unknown', 'mismatch');
CREATE UNIQUE INDEX "TrackedExecutionAttempt_active_basket_leg_key" ON "TrackedExecutionAttempt"("basketId", "leg")
  WHERE "kind" = 'buy' AND "state" NOT IN ('failed', 'expired_unsent', 'expired_absent');
