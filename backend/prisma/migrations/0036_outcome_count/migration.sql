-- A market may have two to eight outcomes, so a buy can be for any of eight positions (0 to 7).
ALTER TABLE "TrackedExecutionAttempt" DROP CONSTRAINT "TrackedExecutionAttempt_leg_check";
ALTER TABLE "TrackedExecutionAttempt" ADD CONSTRAINT "TrackedExecutionAttempt_leg_check" CHECK ("leg" BETWEEN 0 AND 7);
