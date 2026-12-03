ALTER TABLE "WalletAlertPreference"
  ADD COLUMN "opportunityBudgetMicro" TEXT,
  ADD COLUMN "minimumSurplusMicro" TEXT;

ALTER TABLE "WalletAlertPreference"
  ADD CONSTRAINT "WalletAlertPreference_opportunity_rule_check"
  CHECK (("opportunityBudgetMicro" IS NULL AND "minimumSurplusMicro" IS NULL)
    OR ("opportunityBudgetMicro" IN ('5000000', '10000000', '25000000')
      AND "minimumSurplusMicro" ~ '^[0-9]{1,9}$'
      AND "minimumSurplusMicro"::NUMERIC > 0
      AND "minimumSurplusMicro"::NUMERIC < "opportunityBudgetMicro"::NUMERIC));
