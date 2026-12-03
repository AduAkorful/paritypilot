ALTER TABLE "WalletAlertPreference"
  DROP CONSTRAINT "WalletAlertPreference_opportunity_rule_check",
  ADD CONSTRAINT "WalletAlertPreference_opportunity_rule_check"
  CHECK (CASE
    WHEN "opportunityBudgetMicro" IS NULL THEN "minimumSurplusMicro" IS NULL
    WHEN "minimumSurplusMicro" IS NULL THEN FALSE
    WHEN "opportunityBudgetMicro" ~ '^[1-9][0-9]{0,8}$'
      AND "minimumSurplusMicro" ~ '^[0-9]{1,9}$' THEN
        "opportunityBudgetMicro"::INTEGER BETWEEN 3 AND 100000000
        AND "minimumSurplusMicro"::INTEGER > 0
        AND "minimumSurplusMicro"::INTEGER < "opportunityBudgetMicro"::INTEGER
    ELSE FALSE
  END);
