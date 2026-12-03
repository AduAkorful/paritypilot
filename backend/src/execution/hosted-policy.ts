import type { Prisma, PrismaClient } from "@prisma/client";
import { groupFingerprint, UNRESOLVED_WINNING_LEG } from "@paritypilot/domain";
import type { CatalogService } from "../catalog/service.js";
import { CatalogRequestError } from "../catalog/service.js";

type Action = "buy" | "reduce" | "claim";

export class HostedPolicy {
  constructor(
    private readonly db: PrismaClient,
    private readonly catalog: CatalogService,
    readonly group: string,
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
    return { ...availability, atomicBuy: availability.buy, atomicExit: availability.reduce };
  }

  async checkAtomic(group: string, selling = false) {
    return this.check(selling ? "reduce" : "buy", group);
  }

  async check(action: Action, group: string) {
    if (action === "buy" && group !== this.group) throw new CatalogRequestError("Basket entry is limited to the current controlled market.", 409);
    const record = await this.catalog.get(group);
    const observation = record?.observation;
    const duration = observation ? observation.endUnix - observation.startUnix : 0;
    if (!record || !observation || record.source !== "controlled_demo" || !record.approvedFingerprint || duration <= 0) {
      throw new CatalogRequestError("A reviewed active controlled market is required.", 409);
    }
    const approvals = await this.catalog.approvals(group);
    if (!approvals.some(event => event.newStatus === "approved" && event.fingerprint === record.approvedFingerprint && event.reviewEvidence)) {
      throw new CatalogRequestError("This market has no matching controlled review.", 409);
    }
    if (action === "claim") {
      if (groupFingerprint({ ...observation, resolved: false, winningLeg: UNRESOLVED_WINNING_LEG }) !== record.approvedFingerprint) {
        throw new CatalogRequestError("The settlement market differs from the reviewed market.", 409);
      }
      if (!observation.resolved || !observation.legs.some(leg => leg.resolved)) {
        throw new CatalogRequestError("Claims open as the market resolves and its legs finalize.", 409);
      }
    } else if (record.approvalStatus !== "approved" ||
        !this.catalog.currentDecision(record, Math.floor(Date.now() / 1000))?.integrityOk) {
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
    if (action === "buy" && groupAddress !== this.group) return false;
    const [row] = await tx.$queryRaw<Array<{ source: string; approvalStatus: string; decisionVersion: number }>>`
      SELECT "source", "approvalStatus", "decisionVersion" FROM "CatalogGroup"
      WHERE "groupAddress" = ${groupAddress} FOR UPDATE`;
    const preparation = await tx.hostedPreparation.findUnique({ where: { id } });
    return !!row && !!preparation && preparation.action === action && preparation.groupAddress === groupAddress &&
      preparation.wallet === terms.wallet && preparation.market === terms.market && preparation.messageHash === terms.messageHash &&
      preparation.basketId === (terms.basketId ?? null) &&
      preparation.expiresAt.getTime() > Date.now() && row.source === "controlled_demo" &&
      row.decisionVersion === preparation.decisionVersion && (action === "claim" || row.approvalStatus === "approved");
  }

  /** Final atomic market check, serialized against controlled-market suspension or re-review. */
  async lockAtomic(tx: Prisma.TransactionClient, groupAddress: string, decisionVersion: number, fingerprint: string, selling = false) {
    if (!selling && groupAddress !== this.group) return false;
    const [row] = await tx.$queryRaw<Array<{ source: string; approvalStatus: string; decisionVersion: number; approvedFingerprint: string | null }>>`
      SELECT "source", "approvalStatus", "decisionVersion", "approvedFingerprint" FROM "CatalogGroup"
      WHERE "groupAddress" = ${groupAddress} FOR UPDATE`;
    return !!row && row.source === "controlled_demo" && row.approvalStatus === "approved" &&
      row.decisionVersion === decisionVersion && row.approvedFingerprint === fingerprint;
  }
}
