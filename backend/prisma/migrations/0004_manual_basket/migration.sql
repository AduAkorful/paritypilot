CREATE TABLE "ManualBasket" (
    "id" TEXT NOT NULL,
    "wallet" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "state" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ManualBasket_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ManualBasket_wallet_idx" ON "ManualBasket"("wallet");
