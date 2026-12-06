import { CatalogRequestError } from "./service.js";
import type { PrismaClient } from "@prisma/client";
import type { ApprovalEvent, CatalogRecord, CatalogStore } from "./store.js";
import { createSkippingDuplicates } from "../db.js";

export class PrismaCatalogStore implements CatalogStore {
  constructor(private readonly db: PrismaClient) {}

  async list(): Promise<CatalogRecord[]> {
    const rows = await this.db.catalogGroup.findMany({ orderBy: { groupAddress: "asc" } });
    return rows.map(decodeGroup);
  }

  async get(groupAddress: string): Promise<CatalogRecord | null> {
    const row = await this.db.catalogGroup.findUnique({ where: { groupAddress } });
    return row ? decodeGroup(row) : null;
  }

  async save(record: CatalogRecord, replaceQuote = false): Promise<void> {
    const data = encodeGroup(record);
    await this.db.catalogGroup.upsert({
      where: { groupAddress: record.groupAddress },
      create: { groupAddress: record.groupAddress, ...data },
      update: { programId: data.programId, authority: data.authority, groupId: data.groupId, name: data.name, outcomeLabels: data.outcomeLabels, legAddresses: data.legAddresses, startUnix: data.startUnix, endUnix: data.endUnix, observation: data.observation, latest: data.latest, updatedAtUnix: data.updatedAtUnix, resolvedSeenUnix: data.resolvedSeenUnix, ...(replaceQuote ? { quote: data.quote } : {}) },
    });
  }

  async saveQuote(record: CatalogRecord): Promise<void> {
    await this.db.catalogGroup.updateMany({ where: { groupAddress: record.groupAddress }, data: { quote: record.quote ? JSON.stringify(record.quote) : null } });
  }
  async saveWithApproval(record: CatalogRecord, event: ApprovalEvent): Promise<void> {
    const data = encodeGroup(record);
    await this.db.$transaction(async tx => {
      const decisionVersion = record.decisionVersion + 1;
      const changed = event.previousStatus === "absent"
        ? await createSkippingDuplicates(row => tx.catalogGroup.create(row), [{ groupAddress: record.groupAddress, ...data, decisionVersion }])
        : await tx.catalogGroup.updateMany({
          where: { groupAddress: record.groupAddress, decisionVersion: record.decisionVersion, observation: data.observation },
          data: { source: record.source, approvalStatus: record.approvalStatus, approvedFingerprint: record.approvedFingerprint, decisionVersion },
        });
      if (changed.count !== 1) throw new CatalogRequestError("Market review changed. Reload the queue.", 409);
      await tx.approvalEvent.create({ data: encodeEvent(event) });
      if (event.newStatus === "suspended" && event.previousStatus !== "suspended") await tx.$executeRaw`
        INSERT INTO "WalletNotification" ("id", "wallet", "eventKey", "kind", "severity", "title", "message", "href", "createdAt")
        SELECT lower(hex(randomblob(16))), p."wallet", ${`suspension:${event.id}`}, 'market_suspended', 'critical', 'Watched market suspended', 'A group in your tracked baskets was suspended. Review its status before any action.', ${`/market/${record.groupAddress}`}, ${new Date(event.atUnix * 1000)}
        FROM "TrackedBasketPlan" p WHERE p."groupAddress" = ${record.groupAddress} GROUP BY p."wallet"
        ON CONFLICT ("wallet", "eventKey") DO NOTHING`;
    });
  }
  async appendApproval(event: ApprovalEvent): Promise<void> {
    await this.db.approvalEvent.create({ data: encodeEvent(event) });
  }

  async approvals(groupAddress: string): Promise<ApprovalEvent[]> {
    const rows = await this.db.approvalEvent.findMany({
      where: { groupAddress },
      orderBy: { atUnix: "asc" },
    });
    return rows.map((row) => ({
      id: row.id,
      groupAddress: row.groupAddress,
      actor: row.actor,
      atUnix: row.atUnix,
      previousStatus: row.previousStatus as ApprovalEvent["previousStatus"],
      newStatus: row.newStatus as ApprovalEvent["newStatus"],
      rulesNote: row.rulesNote,
      riskNote: row.riskNote,
      fingerprint: row.fingerprint,
      reviewEvidence: row.reviewEvidence ? JSON.parse(row.reviewEvidence) : null,
    }));
  }
}

function decodeGroup(row: {
  groupAddress: string;
  programId: string;
  authority: string;
  groupId: string;
  name: string;
  outcomeLabels: string;
  legAddresses: string;
  startUnix: number;
  endUnix: number;
  source: string;
  approvalStatus: string;
  decisionVersion: number;
  approvedFingerprint: string | null;
  observation: string | null;
  latest: string | null;
  quote: string | null;
  resolvedSeenUnix: number | null;
}): CatalogRecord {
  return {
    groupAddress: row.groupAddress,
    programId: row.programId,
    authority: row.authority,
    groupId: row.groupId,
    name: row.name,
    outcomeLabels: JSON.parse(row.outcomeLabels) as string[],
    legAddresses: JSON.parse(row.legAddresses) as string[],
    startUnix: row.startUnix,
    endUnix: row.endUnix,
    source: row.source as CatalogRecord["source"],
    approvalStatus: row.approvalStatus as CatalogRecord["approvalStatus"],
    approvedFingerprint: row.approvedFingerprint,
    decisionVersion: row.decisionVersion,
    observation: row.observation ? (JSON.parse(row.observation) as CatalogRecord["observation"]) : null,
    latest: row.latest ? (JSON.parse(row.latest) as CatalogRecord["latest"]) : null,
    quote: row.quote ? (JSON.parse(row.quote) as CatalogRecord["quote"]) : null,
    resolvedSeenUnix: row.resolvedSeenUnix,
  };
}

function encodeGroup(record: CatalogRecord) {
  return {
      programId: record.programId,
      authority: record.authority,
      groupId: record.groupId,
      name: record.name,
      outcomeLabels: JSON.stringify(record.outcomeLabels),
      legAddresses: JSON.stringify(record.legAddresses),
      startUnix: record.startUnix,
      endUnix: record.endUnix,
      source: record.source,
      approvalStatus: record.approvalStatus,
      approvedFingerprint: record.approvedFingerprint,
      observation: record.observation ? JSON.stringify(record.observation) : null,
      latest: record.latest ? JSON.stringify(record.latest) : null,
      quote: record.quote ? JSON.stringify(record.quote) : null,
      updatedAtUnix: record.latest?.observedAtUnix ?? 0,
      resolvedSeenUnix: record.resolvedSeenUnix ?? null,
    };

}
function encodeEvent(event: ApprovalEvent) { return { ...event, reviewEvidence: event.reviewEvidence ? JSON.stringify(event.reviewEvidence) : null }; }
