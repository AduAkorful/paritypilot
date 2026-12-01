#!/usr/bin/env bash
set -euo pipefail

: "${PARITY_UPGRADE_DATABASE_URL:?Use an isolated database or schema for upgrade verification}"
export DATABASE_URL="$PARITY_UPGRADE_DATABASE_URL"

fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
cp backend/prisma/schema.prisma "$fixture/schema.prisma"
mkdir "$fixture/migrations"
cp backend/prisma/migrations/migration_lock.toml "$fixture/migrations/"
for migration in backend/prisma/migrations/00{01..15}_*; do
  cp -R "$migration" "$fixture/migrations/"
done

pnpm --filter @paritypilot/backend exec prisma migrate deploy --schema "$fixture/schema.prisma"
printf '%s\n' "
INSERT INTO \"TrackedClaimAttempt\" (
  \"id\", \"wallet\", \"group\", \"market\", \"legIndex\", \"signature\", \"messageHash\",
  \"yesMint\", \"noMint\", \"winningSide\", \"yesBurnMicro\", \"noBurnMicro\",
  \"collateralMicro\", \"feeLamports\", \"state\"
) VALUES (
  'migration-fixture', 'fixture-wallet', 'fixture-group', 'fixture-market', 0, 'fixture-signature',
  'fixture-message', 'fixture-yes', 'fixture-no', 'no', '0', '5', '5', '1', 'recorded'
);
" | pnpm --filter @paritypilot/backend exec prisma db execute --schema "$fixture/schema.prisma" --stdin

pnpm --filter @paritypilot/backend exec prisma migrate deploy
printf '%s\n' "
DO \$\$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM \"TrackedClaimAttempt\" AS claim
    JOIN \"ManualExecutionReservation\" AS reservation ON reservation.\"attemptId\" = claim.\"id\"
    WHERE claim.\"id\" = 'migration-fixture' AND claim.\"state\" = 'recorded'
      AND claim.\"blockhash\" IS NULL AND reservation.\"basketId\" IS NULL
  ) THEN RAISE EXCEPTION 'Migration lost the unresolved legacy claim reservation';
  END IF;
END \$\$;
" | pnpm --filter @paritypilot/backend exec prisma db execute --schema prisma/schema.prisma --stdin
