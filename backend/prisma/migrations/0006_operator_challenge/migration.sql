CREATE TABLE "OperatorChallenge" (
  "id" TEXT NOT NULL,
  "operator" TEXT NOT NULL,
  "method" TEXT NOT NULL,
  "path" TEXT NOT NULL,
  "bodyHash" TEXT NOT NULL,
  "audience" TEXT NOT NULL,
  "cluster" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "consumedAt" TIMESTAMP(3),
  CONSTRAINT "OperatorChallenge_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "OperatorChallenge_expiresAt_idx" ON "OperatorChallenge"("expiresAt");
