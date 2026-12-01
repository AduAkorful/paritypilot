CREATE TABLE "MarketObservation" (
 "id" TEXT NOT NULL PRIMARY KEY,
 "groupAddress" TEXT NOT NULL,
 "observedAtUnix" INTEGER NOT NULL,
 "bucketUnix" INTEGER NOT NULL,
 "slot" TEXT NOT NULL,
 "fingerprint" TEXT NOT NULL,
 "payload" TEXT NOT NULL,
 "payloadHash" TEXT NOT NULL
);
CREATE UNIQUE INDEX "MarketObservation_groupAddress_bucketUnix_key" ON "MarketObservation"("groupAddress", "bucketUnix");
CREATE INDEX "MarketObservation_groupAddress_observedAtUnix_idx" ON "MarketObservation"("groupAddress", "observedAtUnix");
CREATE INDEX "MarketObservation_observedAtUnix_idx" ON "MarketObservation"("observedAtUnix");
CREATE TABLE "ActivityClassification" (
 "wallet" TEXT NOT NULL PRIMARY KEY, "category" TEXT NOT NULL, "actor" TEXT NOT NULL, "reason" TEXT NOT NULL, "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE TABLE "ActivityClassificationEvent" (
 "id" TEXT NOT NULL PRIMARY KEY, "wallet" TEXT NOT NULL, "category" TEXT NOT NULL, "actor" TEXT NOT NULL, "reason" TEXT NOT NULL, "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "ActivityClassificationEvent_wallet_at_idx" ON "ActivityClassificationEvent"("wallet", "at");
