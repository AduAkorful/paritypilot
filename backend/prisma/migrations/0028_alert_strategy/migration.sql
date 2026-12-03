ALTER TABLE "WalletAlertPreference"
  ADD COLUMN "opportunityStrategy" TEXT NOT NULL DEFAULT 'no',
  ADD CONSTRAINT "WalletAlertPreference_strategy_check" CHECK ("opportunityStrategy" IN ('yes', 'no', 'both'));
