ALTER TABLE "MarketObservation"
  ADD COLUMN "quoteSnapshot" TEXT,
  ADD COLUMN "quoteSnapshotHash" TEXT,
  ADD CONSTRAINT "MarketObservation_quote_snapshot_pair" CHECK (
    ("quoteSnapshot" IS NULL) = ("quoteSnapshotHash" IS NULL)
  );
