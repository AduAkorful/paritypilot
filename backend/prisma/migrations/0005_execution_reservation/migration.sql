CREATE TABLE "ManualExecutionReservation" (
    "wallet" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "basketId" TEXT NOT NULL,
    "attemptId" TEXT NOT NULL,
    CONSTRAINT "ManualExecutionReservation_pkey" PRIMARY KEY ("wallet", "market")
);
CREATE UNIQUE INDEX "ManualExecutionReservation_basketId_key" ON "ManualExecutionReservation"("basketId");
CREATE UNIQUE INDEX "ManualExecutionReservation_attemptId_key" ON "ManualExecutionReservation"("attemptId");
