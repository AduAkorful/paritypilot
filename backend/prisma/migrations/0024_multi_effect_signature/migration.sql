DROP INDEX "TrackedExecutionAttempt_signature_key";
CREATE INDEX "TrackedExecutionAttempt_signature_idx" ON "TrackedExecutionAttempt"("signature");
