-- Catalog candidates, the latest chain snapshot, and the approval audit log.

CREATE TABLE "CatalogGroup" (
    "groupAddress" TEXT NOT NULL,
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
    "observation" TEXT,
    "latest" TEXT,
    "updatedAtUnix" INTEGER NOT NULL,

    CONSTRAINT "CatalogGroup_pkey" PRIMARY KEY ("groupAddress")
);

CREATE TABLE "ApprovalEvent" (
    "id" TEXT NOT NULL,
    "groupAddress" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "atUnix" INTEGER NOT NULL,
    "previousStatus" TEXT NOT NULL,
    "newStatus" TEXT NOT NULL,
    "rulesNote" TEXT NOT NULL,
    "riskNote" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,

    CONSTRAINT "ApprovalEvent_pkey" PRIMARY KEY ("id")
);
