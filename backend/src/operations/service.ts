import { OPEN_ATTEMPT_STATES } from "../execution/send-state.js";
import { SCANNER_MAX_AGE_SECONDS, type OperatorReadinessReport } from "@paritypilot/domain";
import type { PrismaClient } from "@prisma/client";
import { openReadClient, assertDevnetSendAllowed, type NetworkConfig } from "@paritypilot/protocol";
import type { CatalogService } from "../catalog/service.js";
const REQUIRED_MIGRATION = "0035_outcome_positions";

export async function catalogReadiness(db: PrismaClient | null, catalog: CatalogService, nowUnix: number) {
  if (!db) return { ready: false, reason: "postgres_required" } as const;
  try {
    const [row] = await db.$queryRaw<Array<{ ready: boolean }>>`
      SELECT EXISTS (SELECT 1 FROM "_prisma_migrations"
        WHERE migration_name = ${REQUIRED_MIGRATION} AND finished_at IS NOT NULL AND rolled_back_at IS NULL)
      AND NOT EXISTS (SELECT 1 FROM "_prisma_migrations"
        WHERE finished_at IS NULL AND rolled_back_at IS NULL) AS ready`;
    if (!row?.ready) return { ready: false, reason: "schema_not_ready" } as const;
  } catch {
    return { ready: false, reason: "storage_unavailable" } as const;
  }
  if (catalog.health.tradingSuspended) return { ready: false, reason: catalog.health.reason ?? "catalog_suspended" } as const;
  const published = catalog.health.lastSuccessUnix;
  if (published === null) return { ready: false, reason: "catalog_unpublished" } as const;
  const age = nowUnix - published;
  if (age < 0 || age > SCANNER_MAX_AGE_SECONDS) return { ready: false, reason: "catalog_stale" } as const;
  return { ready: true, reason: null } as const;
}

export class OperatorReadiness {
  constructor(private readonly db: PrismaClient, private readonly catalog: CatalogService, private readonly network: NetworkConfig, private readonly authorization: { operator: boolean; wallet: boolean }, private readonly open = openReadClient, private readonly clock = () => new Date()) {}
  async inspect(): Promise<OperatorReadinessReport> {
    const now = this.clock();
    let database = false, rpc = false, migration: string | null = null;
    try {
      const rows = await this.db.$queryRaw<Array<{ migration_name: string }>>`SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY finished_at DESC`;
      migration = rows[0]?.migration_name ?? null; database = rows.some(row => row.migration_name === REQUIRED_MIGRATION);
    } catch { /* Counts below are skipped when storage is unavailable or not migrated. */ }
    try { const { connection } = this.open(this.network); assertDevnetSendAllowed({ ...this.network, genesisHash: await connection.getGenesisHash() }); rpc = true; } catch { /* No endpoint details or credentials are returned. */ }
    const expired = database ? await this.expiredCounts(now) : null;
    const [unresolvedAttempts, reservations, approvedGroups, unresolvedClaims] = database ? await Promise.all([
      this.db.trackedExecutionAttempt.count({ where: { state: { in: OPEN_ATTEMPT_STATES } } }),
      this.db.manualExecutionReservation.count(), this.db.catalogGroup.count({ where: { approvalStatus: "approved", approvedFingerprint: { not: null } } }),
      this.db.trackedClaimAttempt.count({ where: { state: { in: OPEN_ATTEMPT_STATES } } }),
    ]) : [null, null, null, null];
    const persistedAt = database && this.catalog.health.lastSuccessUnix === null
      ? (await this.db.catalogGroup.aggregate({ _max: { updatedAtUnix: true } }))._max.updatedAtUnix : null;
    const latest = this.catalog.health.lastSuccessUnix ?? persistedAt;
    const age = latest === null ? null : Math.floor(now.getTime() / 1000) - latest;
    const catalogFresh = age !== null && age >= 0 && age <= SCANNER_MAX_AGE_SECONDS && !this.catalog.health.tradingSuspended;
    return {
      at: now.toISOString(), cluster: this.network.cluster, readOnlyReady: database && rpc && catalogFresh && this.authorization.operator && this.authorization.wallet,
      tradingReady: false, claimsReady: false,
      storage: { available: database, migration }, rpc: { devnetVerified: rpc }, authorization: this.authorization,
      catalog: { fresh: catalogFresh, ageSeconds: age, approvedGroups }, reconciliation: { unresolvedAttempts, reservations, unresolvedClaims }, expiredChallenges: expired,
      releaseGates: ["funded_protocol_proof", "guest_and_external_wallet_browser_validation", "validated_trade_sender", "validated_full_wallet_claim_sender", "approved_demo_and_rules", "production_security_and_deployment_review"],
    };
  }
  private async expiredCounts(now: Date) {
    const where = { expiresAt: { lte: now } };
    const [operator, portfolio, baskets, settlement, notifications, alertSettings, claims] = await Promise.all([this.db.operatorChallenge.count({ where }), this.db.walletReadChallenge.count({ where }), this.db.walletBasketChallenge.count({ where }), this.db.walletSettlementChallenge.count({ where }), this.db.walletNotificationChallenge.count({ where }), this.db.walletAlertPreferenceChallenge.count({ where }), this.db.walletClaimChallenge.count({ where })]);
    return { operator, portfolio, baskets, settlement, notifications, alertSettings, claims };
  }
  async pruneExpired() {
    const now = this.clock(), where = { expiresAt: { lte: now } };
    // Hosted preparations only gate a broadcast before they expire; keep a day for diagnosis.
    const preparationCutoff = new Date(now.getTime() - 24 * 60 * 60 * 1_000);
    await this.db.hostedPreparation.deleteMany({ where: { expiresAt: { lte: preparationCutoff } } });
    const rows = await this.db.$transaction([this.db.operatorChallenge.deleteMany({ where }), this.db.walletReadChallenge.deleteMany({ where }), this.db.walletBasketChallenge.deleteMany({ where }), this.db.walletSettlementChallenge.deleteMany({ where }), this.db.walletNotificationChallenge.deleteMany({ where }), this.db.walletAlertPreferenceChallenge.deleteMany({ where }), this.db.walletClaimChallenge.deleteMany({ where }), this.db.walletReadSession.deleteMany({ where })]);
    return { at: now.toISOString(), removed: { operator: rows[0]!.count, portfolio: rows[1]!.count, baskets: rows[2]!.count, settlement: rows[3]!.count, notifications: rows[4]!.count, alertSettings: rows[5]!.count, claims: rows[6]!.count } };
  }
}
