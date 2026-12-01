import { isDeepStrictEqual } from "node:util";
import { CatalogRequestError } from "./service.js";
import type { ReviewEvidence } from "./review.js";
import type { ApprovalStatus, CatalogReviewRecord } from "@paritypilot/domain";

export type CatalogRecord = CatalogReviewRecord;

export type ApprovalEvent = {
  id: string;
  groupAddress: string;
  actor: string;
  atUnix: number;
  previousStatus: ApprovalStatus | "absent";
  newStatus: ApprovalStatus;
  rulesNote: string;
  riskNote: string;
  fingerprint: string;
  reviewEvidence?: ReviewEvidence | null;
};

export interface CatalogStore {
  list(): Promise<CatalogRecord[]>;
  get(groupAddress: string): Promise<CatalogRecord | null>;
  save(record: CatalogRecord, replaceQuote?: boolean): Promise<void>;
  appendApproval(event: ApprovalEvent): Promise<void>;
  saveWithApproval(record: CatalogRecord, event: ApprovalEvent): Promise<void>;
  saveQuote(record: CatalogRecord): Promise<void>;
  approvals(groupAddress: string): Promise<ApprovalEvent[]>;
}

export class MemoryCatalogStore implements CatalogStore {
  private readonly groups = new Map<string, CatalogRecord>();
  private readonly events: ApprovalEvent[] = [];

  async list(): Promise<CatalogRecord[]> {
    return structuredClone([...this.groups.values()]);
  }

  async get(groupAddress: string): Promise<CatalogRecord | null> {
    return structuredClone(this.groups.get(groupAddress) ?? null);
  }

  async save(record: CatalogRecord, replaceQuote = false): Promise<void> {
    const old = this.groups.get(record.groupAddress);
    this.groups.set(record.groupAddress, structuredClone(old ? { ...record, source: old.source, approvalStatus: old.approvalStatus, approvedFingerprint: old.approvedFingerprint, decisionVersion: old.decisionVersion, quote: replaceQuote ? record.quote : old.quote } : record));
  }

  async saveQuote(record: CatalogRecord): Promise<void> {
    const old = this.groups.get(record.groupAddress);
    if (old) this.groups.set(record.groupAddress, structuredClone({ ...old, quote: record.quote }));
  }

  async saveWithApproval(record: CatalogRecord, event: ApprovalEvent): Promise<void> {
    const old = this.groups.get(record.groupAddress);
    if (event.previousStatus === "absent" ? old !== undefined :
        !old || old.decisionVersion !== record.decisionVersion || !isDeepStrictEqual(old.observation, record.observation)) {
      throw new CatalogRequestError("Market review changed. Reload the queue.", 409);
    }
    this.groups.set(record.groupAddress, structuredClone({
      ...(old ?? record), source: record.source, approvalStatus: record.approvalStatus,
      approvedFingerprint: record.approvedFingerprint, decisionVersion: record.decisionVersion + 1,
    }));
    this.events.push(structuredClone(event));
  }

  async appendApproval(event: ApprovalEvent): Promise<void> {
    this.events.push({ ...event });
  }

  async approvals(groupAddress: string): Promise<ApprovalEvent[]> {
    return this.events.filter((event) => event.groupAddress === groupAddress);
  }
}
