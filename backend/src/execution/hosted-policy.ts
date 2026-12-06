import type { Prisma, PrismaClient } from "@prisma/client";
import { AUTOMATIC_BASKET_LIMIT_MICRO, AUTOMATIC_WALLET_MARKET_LIMIT_MICRO, groupFingerprint, MAX_BUDGET_MICRO, UNRESOLVED_WINNING_LEG, type ManualBasket } from "@paritypilot/domain";
import { reviewedBy } from "../catalog/auto-approval.js";
import type { CatalogService } from "../catalog/service.js";
import { CatalogRequestError } from "../catalog/service.js";

type Action = "buy" | "reduce" | "claim";

export { AUTOMATIC_BASKET_LIMIT_MICRO, AUTOMATIC_WALLET_MARKET_LIMIT_MICRO };

export type EntryLimits = { reviewedBy: "operator" | "automatic"; basketMicro: bigint; walletMarketMicro: bigint | null };

const dollars = (micro: bigint) => "$" + (Number(micro) / 1_000_000).toFixed(2);

export class HostedPolicy {
  constructor(
    private readonly db: PrismaClient,
    private readonly catalog: CatalogService,
    /** When set, baskets can only be opened on this one market. Unset opens every listed market. */
    readonly group: string | null,
    /**
     * Wallet kinds (for example "guest", "phantom") whose one-transaction basket passed a
     * recorded measurement. Empty keeps atomic entry and exit off; a builder-signer result
     * never enables a browser wallet.
     */
    readonly atomicWallets: readonly string[] = [],
  ) {}

  async availability(group: string) {
    const checks = await Promise.all((["buy", "reduce", "claim"] as const).map(async action => {
      try {
        await this.check(action, group);
        return [action, { enabled: true, reason: null }] as const;
      } catch (error) {
        if (!(error instanceof CatalogRequestError)) throw error;
        return [action, { enabled: false, reason: error.message }] as const;
      }
    }));
    const availability = Object.fromEntries(checks);
    const limits = await this.limits(group).catch(() => null);
    const unmeasured = { enabled: false, reason: "One-transaction baskets are not yet verified for browser wallets. Each leg is approved separately." };
    // One transaction was measured with three swaps; a market of any other size is bought one outcome at a time.
    const measured = this.atomicWallets.length > 0 && (await this.catalog.get(group))?.legAddresses.length === 3;
    return {
      ...availability,
      atomicBuy: measured ? availability.buy : unmeasured,
      atomicExit: measured ? availability.reduce : unmeasured,
      atomicWallets: measured ? this.atomicWallets : [],
      ...(limits ? { reviewedBy: limits.reviewedBy, basketLimitMicro: limits.basketMicro.toString(),
        walletMarketLimitMicro: limits.walletMarketMicro?.toString() ?? null } : {}),
    };
  }

  /** Who approved a listed market decides how much a basket on it may hold. */
  async limits(group: string): Promise<EntryLimits> {
    const record = await this.catalog.get(group);
    const approvals = record?.approvedFingerprint ? await this.catalog.approvals(group) : [];
    const approval = [...approvals].reverse().find(event => event.newStatus === "approved" && event.fingerprint === record!.approvedFingerprint && event.reviewEvidence);
    if (!approval) throw new CatalogRequestError("This market has no matching review.", 409);
    return reviewedBy(approval) === "automatic"
      ? { reviewedBy: "automatic", basketMicro: AUTOMATIC_BASKET_LIMIT_MICRO, walletMarketMicro: AUTOMATIC_WALLET_MARKET_LIMIT_MICRO }
      : { reviewedBy: "operator", basketMicro: MAX_BUDGET_MICRO, walletMarketMicro: null };
  }

  /**
   * Refuses a basket that is larger than its market allows, or that would take this wallet past the
   * market's total. Baskets stopped before anything was bought do not count toward the total.
   */
  async checkEntry(wallet: string, group: string, budgetMicro: bigint, basketId?: string) {
    const limits = await this.limits(group);
    if (budgetMicro > limits.basketMicro) {
      throw new CatalogRequestError(limits.reviewedBy === "automatic"
        ? "This market was listed automatically, so a basket here is limited to " + dollars(limits.basketMicro) + "."
        : "A basket is limited to " + dollars(limits.basketMicro) + ".", 409);
    }
    if (limits.walletMarketMicro === null) return;
    const plans = await this.db.trackedBasketPlan.findMany({ where: { wallet, groupAddress: group }, select: { id: true, budgetMicro: true } });
    const rows = await this.db.manualBasket.findMany({ where: { id: { in: plans.map(plan => plan.id) } }, select: { id: true, state: true } });
    const states = new Map(rows.map(row => [row.id, JSON.parse(row.state) as ManualBasket]));
    let committed = budgetMicro;
    for (const plan of plans) {
      if (plan.id === basketId) continue;
      const basket = states.get(plan.id);
      const untouched = basket?.stopped && basket.legs.every(leg => (leg.status === "ready" || leg.status === "skipped") && leg.acquiredMicro === null);
      if (!untouched) committed += BigInt(plan.budgetMicro);
    }
    if (committed > limits.walletMarketMicro) {
      throw new CatalogRequestError("This market was listed automatically, so one wallet can put at most " + dollars(limits.walletMarketMicro) + " into it across all baskets.", 409);
    }
  }

  async checkAtomic(group: string, selling = false) {
    if (this.atomicWallets.length === 0) throw new CatalogRequestError("One-transaction baskets are not enabled.", 409);
    return this.check(selling ? "reduce" : "buy", group);
  }

  async check(action: Action, group: string) {
    if (action === "buy" && this.group !== null && group !== this.group) throw new CatalogRequestError("Basket entry is limited to one market right now.", 409);
    const record = await this.catalog.get(group);
    const observation = record?.observation;
    const duration = observation ? observation.endUnix - observation.startUnix : 0;
    if (!record || !observation || !record.approvedFingerprint || duration <= 0) {
      throw new CatalogRequestError("A listed market is required.", 409);
    }
    const approvals = await this.catalog.approvals(group);
    if (!approvals.some(event => event.newStatus === "approved" && event.fingerprint === record.approvedFingerprint && event.reviewEvidence)) {
      throw new CatalogRequestError("This market has no matching review.", 409);
    }
    if (action === "claim") {
      if (groupFingerprint({ ...observation, resolved: false, winningLeg: UNRESOLVED_WINNING_LEG }) !== record.approvedFingerprint) {
        throw new CatalogRequestError("The settlement market differs from the reviewed market.", 409);
      }
      if (!observation.resolved || !observation.legs.some(leg => leg.resolved)) {
        throw new CatalogRequestError("Claims open as the market resolves and its legs finalize.", 409);
      }
    } else if (action === "reduce") {
      // Suspension and stale snapshots stop new buys; holders keep a way out until trading closes.
      if (observation.resolved || Math.floor(Date.now() / 1000) >= observation.endUnix) {
        throw new CatalogRequestError("Recovery sales close when the market stops trading.", 409);
      }
    } else if (record.approvalStatus !== "approved" || !this.catalog.tradable(record, Math.floor(Date.now() / 1000))) {
      throw new CatalogRequestError("Current approved trading conditions are required.", 409);
    }
    return record.decisionVersion;
  }

  async record(input: {
    id: string; action: Action; wallet: string; groupAddress: string; market: string; basketId?: string;
    leg: number; decisionVersion: number; expiresAtMs: number; messageHash: string;
  }) {
    const { expiresAtMs, ...data } = input;
    await this.db.hostedPreparation.create({ data: { ...data, expiresAt: new Date(expiresAtMs) } });
  }

  async lock(tx: Prisma.TransactionClient, id: string, action: Action, groupAddress: string,
    terms: { wallet: string; market: string; messageHash: string; basketId?: string | null }) {
    if (action === "buy" && this.group !== null && groupAddress !== this.group) return false;
    const [row] = await tx.$queryRaw<Array<{ source: string; approvalStatus: string; decisionVersion: number }>>`
      SELECT "source", "approvalStatus", "decisionVersion" FROM "CatalogGroup"
      WHERE "groupAddress" = ${groupAddress} FOR UPDATE`;
    const preparation = await tx.hostedPreparation.findUnique({ where: { id } });
    return !!row && !!preparation && preparation.action === action && preparation.groupAddress === groupAddress &&
      preparation.wallet === terms.wallet && preparation.market === terms.market && preparation.messageHash === terms.messageHash &&
      preparation.basketId === (terms.basketId ?? null) &&
      preparation.expiresAt.getTime() > Date.now() &&
      row.decisionVersion === preparation.decisionVersion && (action !== "buy" || row.approvalStatus === "approved");
  }

  /** Final atomic market check, serialized against suspension or re-review. */
  async lockAtomic(tx: Prisma.TransactionClient, groupAddress: string, decisionVersion: number, fingerprint: string, selling = false) {
    if (!selling && this.group !== null && groupAddress !== this.group) return false;
    const [row] = await tx.$queryRaw<Array<{ source: string; approvalStatus: string; decisionVersion: number; approvedFingerprint: string | null }>>`
      SELECT "source", "approvalStatus", "decisionVersion", "approvedFingerprint" FROM "CatalogGroup"
      WHERE "groupAddress" = ${groupAddress} FOR UPDATE`;
    if (!row || row.decisionVersion !== decisionVersion) return false;
    // A sale only needs the decision it was prepared under; a buy also needs that decision to be a current approval.
    return selling || (row.approvalStatus === "approved" && row.approvedFingerprint === fingerprint);
  }
}
