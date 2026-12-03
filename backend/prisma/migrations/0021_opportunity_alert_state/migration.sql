CREATE TABLE "OpportunityAlertState" (
  "wallet" TEXT NOT NULL,
  "groupAddress" TEXT NOT NULL,
  "budgetMicro" TEXT NOT NULL,
  "armed" BOOLEAN NOT NULL DEFAULT TRUE,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "OpportunityAlertState_pkey" PRIMARY KEY ("wallet", "groupAddress", "budgetMicro")
);
