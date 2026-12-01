BEGIN;

-- A recovery sale has its own journal entry alongside the reconciled buy.
-- Wallet-market reservations still serialize live buys, reductions and claims.
DROP INDEX "TrackedExecutionAttempt_active_basket_leg_key";
CREATE UNIQUE INDEX "TrackedExecutionAttempt_active_basket_leg_key"
  ON "TrackedExecutionAttempt"("basketId", "leg")
  WHERE "kind" = 'buy' AND "state" NOT IN ('failed', 'expired_unsent', 'expired_absent');

COMMIT;
