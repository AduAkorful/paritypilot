ALTER TABLE "TrackedBasketPlan"
  ADD COLUMN "strategy" TEXT NOT NULL DEFAULT 'no',
  ADD COLUMN "yesRiskReviewVersion" INTEGER,
  ADD CONSTRAINT "TrackedBasketPlan_strategy_risk_check" CHECK (
    ("strategy" = 'no' AND "yesRiskReviewVersion" IS NULL)
    OR ("strategy" = 'yes' AND "yesRiskReviewVersion" IS NOT NULL)
  );

ALTER TABLE "HostedPreparation" ADD COLUMN "details" TEXT;
