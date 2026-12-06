import { randomUUID } from "node:crypto";
import {
  classifyGroup,
  DEFAULT_BUDGET_MICRO,
  QUOTE_MAX_AGE_SECONDS,
  groupFingerprint,
  summarizeCreators,
  type ApprovalStatus,
  type CatalogDecision,
  type CreatorRecord,
  type GroupQuote,
  type ObservedGroup,
  type SourceClassification,
} from "@paritypilot/domain";
import { validateReview, type ReviewEvidence } from "./review.js";
import type { CatalogRecord, CatalogStore } from "./store.js";

export class CatalogRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Structured, non-sensitive facts the client needs to offer the next step. */
    readonly detail?: Record<string, string>,
  ) {
    super(message);
    this.name = "CatalogRequestError";
  }
}

export type CatalogHealth = {
  tradingSuspended: boolean;
  reason: string | null;
  lastSuccessUnix: number | null;
  lastAttemptUnix: number | null;
  store: "memory" | "database";
};

/** How old the last market snapshot may be before new baskets are refused. */
export const LATE_SNAPSHOT_SECONDS = 60;

/** Creator records change only when discovery finds a new result, so they are recomputed at most this often. */
const CREATOR_CACHE_SECONDS = 60;

export class CatalogService {
  readonly health: CatalogHealth;
  private creatorCache: { atUnix: number; records: Map<string, CreatorRecord> } | null = null;

  constructor(
    private readonly store: CatalogStore,
    private readonly identity: { programId: string; collateralMint: string },
    storeKind: CatalogHealth["store"],
  ) {
    this.health = {
      tradingSuspended: false,
      reason: null,
      lastSuccessUnix: null,
      lastAttemptUnix: null,
      store: storeKind,
    };
  }

  currentDecision(record: CatalogRecord, nowUnix: number): CatalogDecision | null {
    if (!record.observation) return record.latest;
    return classifyGroup(record.observation, {
      ...this.identity, nowUnix, source: record.source, approval: record.approvalStatus,
      approvedFingerprint: record.approvedFingerprint, quoteValidated: false,
      chainHalted: this.health.tradingSuspended,
      accountMissing: record.latest?.reasons.includes("account_missing") ?? false,
    });
  }

  /**
   * Whether a basket may be opened on this market. A price pass that runs late must not switch
   * buying off and on, because preparing a buy reads the chain again. A snapshot older than
   * LATE_SNAPSHOT_SECONDS means the refresh has stopped, and buying stops with it.
   */
  tradable(record: CatalogRecord, nowUnix: number): CatalogDecision | null {
    const decision = this.currentDecision(record, nowUnix);
    if (!decision || decision.integrityOk) return decision;
    const age = record.observation ? nowUnix - record.observation.observedAtUnix : -1;
    return age >= 0 && age <= LATE_SNAPSHOT_SECONDS &&
      decision.reasons.every(reason => reason === "stale_snapshot" || reason === "quote_unvalidated") ? decision : null;
  }

  /** Every creator's record, from the latest stored observation of each of their markets. */
  async creators(nowUnix: number): Promise<Map<string, CreatorRecord>> {
    if (this.creatorCache && nowUnix - this.creatorCache.atUnix < CREATOR_CACHE_SECONDS && nowUnix >= this.creatorCache.atUnix) return this.creatorCache.records;
    const markets = (await this.store.list()).flatMap(record => record.observation ? [{
      authority: record.authority, endUnix: record.observation.endUnix, resolved: record.observation.resolved,
      winningLeg: record.observation.winningLeg, resolvedSeenUnix: record.resolvedSeenUnix ?? null,
    }] : []);
    const records = summarizeCreators(markets, nowUnix);
    this.creatorCache = { atUnix: nowUnix, records };
    return records;
  }

  async list(): Promise<CatalogRecord[]> {
    return this.store.list();
  }

  async get(groupAddress: string): Promise<CatalogRecord | null> {
    return this.store.get(groupAddress);
  }

  async approvals(groupAddress: string) {
    return this.store.approvals(groupAddress);
  }

  async register(input: {
    groupAddress: string;
    source: SourceClassification;
    actor: string;
    nowUnix: number;
  }): Promise<CatalogRecord> {
    const existing = await this.store.get(input.groupAddress);
    if (!existing) {
      const record = emptyRecord(input.groupAddress, input.source);
      await this.store.saveWithApproval(record, {
        id: randomUUID(),
        groupAddress: input.groupAddress,
        actor: input.actor,
        atUnix: input.nowUnix,
        previousStatus: "absent",
        newStatus: "candidate",
        rulesNote: `source ${input.source}`,
        riskNote: "",
        fingerprint: "",
      });
      return record;
    }
    const previousStatus = existing.approvalStatus;
    if (existing.source !== input.source) { existing.approvalStatus = "candidate"; existing.approvedFingerprint = null; }
    existing.source = input.source;
    existing.latest = reclassify(existing, this.identity, input.nowUnix);
    await this.store.saveWithApproval(existing, {
      id: randomUUID(),
      groupAddress: input.groupAddress,
      actor: input.actor,
      atUnix: input.nowUnix,
      previousStatus,
      newStatus: existing.approvalStatus,
      rulesNote: `source ${input.source}`,
      riskNote: "",
      fingerprint: existing.latest?.fingerprint ?? "",
    });
    return existing;
  }

  async applyRead(groups: ObservedGroup[], nowUnix: number, chainHalted: boolean, quotes?: readonly { groupAddress: string; quote: GroupQuote }[], complete = true, failedAddresses: readonly string[] = [], keep: ReadonlySet<string> = new Set()): Promise<void> {
    const byAddress = new Map(quotes?.map(item => [item.groupAddress, item.quote]));
    this.creatorCache = null;
    const seen = new Set<string>();
    const apply = async (group: ObservedGroup) => {
      seen.add(group.groupAddress);
      // A newer read already owns these markets; this one only confirms they still exist.
      if (keep.has(group.groupAddress)) return;
      const existing = await this.store.get(group.groupAddress);
      const source = existing?.source ?? "reviewed_external";
      const approval = existing?.approvalStatus ?? "candidate";
      const decision = classifyGroup(group, {
        ...this.identity,
        nowUnix,
        source,
        approval,
        approvedFingerprint: existing?.approvedFingerprint ?? null,
        quoteValidated: false,
        chainHalted,
      });
      await this.store.save({
        groupAddress: group.groupAddress,
        programId: group.programId,
        authority: group.authority,
        groupId: group.groupId,
        name: group.name,
        outcomeLabels: group.legs.map((leg) => leg.label),
        legAddresses: group.legs.map((leg) => leg.address),
        startUnix: group.startUnix,
        endUnix: group.endUnix,
        source,
        approvalStatus: approval,
        decisionVersion: existing?.decisionVersion ?? 0,
        approvedFingerprint: existing?.approvedFingerprint ?? null,
        observation: group,
        latest: decision,
        // Only a change seen between two reads is timed; a market already resolved when first read stays unrecorded.
        resolvedSeenUnix: existing?.resolvedSeenUnix ??
          (group.resolved && existing?.observation && !existing.observation.resolved ? group.observedAtUnix : null),
        quote: quotes ? byAddress.get(group.groupAddress) ?? null : existing?.quote ?? null,
      }, quotes !== undefined);
    };
    // A price pass touches each listed market once, and the rows are independent, so they are written together:
    // one slow statement then delays one market instead of every market behind it. A full discovery read covers
    // the whole program and stays one at a time so it cannot crowd the price pass out of the connection pool.
    if (complete) for (const group of groups) await apply(group);
    else await Promise.all(groups.map(apply));
    for (const address of failedAddresses) {
      if (seen.has(address)) continue;
      const existing = await this.store.get(address);
      if (existing) await this.store.saveQuote({ ...existing, quote: null });
    }
    if (chainHalted || !complete) return;
    for (const existing of await this.store.list()) {
      if (seen.has(existing.groupAddress) || !existing.observation) continue;
      const decision = classifyGroup(existing.observation, {
        ...this.identity,
        nowUnix,
        source: existing.source,
        approval: existing.approvalStatus,
        approvedFingerprint: existing.approvedFingerprint,
        quoteValidated: false,
        chainHalted: false,
        accountMissing: true,
      });
      existing.latest = decision;
      await this.store.save({ ...existing, quote: null }, true);
    }
  }

  async attachQuotes(quotes: { groupAddress: string; quote: GroupQuote }[]): Promise<void> {
    for (const item of quotes) {
      const existing = await this.store.get(item.groupAddress);
      if (!existing) continue;
      if (!existing.observation || item.quote.quotedAtUnix !== existing.observation.observedAtUnix) continue;
      existing.quote = { ...item.quote, observationSlot: existing.observation.slot };
      await this.store.saveQuote(existing);
    }
  }

  async decide(input: {
    groupAddress: string;
    status: ApprovalStatus;
    decisionVersion?: number;
    observedFingerprint?: string | null;
    reviewEvidence?: unknown;
    rulesNote: string;
    riskNote: string;
    actor: string;
    nowUnix: number;
  }): Promise<CatalogRecord> {
    const record = await this.store.get(input.groupAddress);
    if (!record) throw new CatalogRequestError("Group is not in the catalog.", 404);
    if ((input.decisionVersion !== undefined && input.decisionVersion !== record.decisionVersion) ||
        (input.observedFingerprint !== undefined && input.observedFingerprint !== (record.observation ? groupFingerprint(record.observation) : null))) {
      throw new CatalogRequestError("Market review changed. Reload the queue.", 409);
    }
    if (input.status === "approved" && !record.observation) {
      throw new CatalogRequestError("A chain snapshot is required before approval.", 409);
    }
    if (input.status === "approved" && (!input.rulesNote.trim() || !input.riskNote.trim())) {
      throw new CatalogRequestError("Approval requires rules and risk notes.", 400);
    }
    if (input.status === "approved" && !this.currentDecision(record, input.nowUnix)?.integrityOk) {
      throw new CatalogRequestError("A fresh, valid and active group is required before approval.", 409);
    }
    let reviewEvidence: ReviewEvidence | null = null;
    if (input.status === "approved") {
      const quote = record.quote;
      const age = quote ? input.nowUnix - quote.quotedAtUnix : -1;
      if (!quote || quote.budgetMicro !== DEFAULT_BUDGET_MICRO.toString() ||
          quote.quotedAtUnix !== record.observation!.observedAtUnix || quote.observationSlot !== record.observation!.slot || age < 0 || age > QUOTE_MAX_AGE_SECONDS ||
          !quote.liquidityVerified || quote.yesPrices === null) {
        throw new CatalogRequestError("A fresh quote on every outcome at the default budget is required for approval.", 409);
      }
      try { reviewEvidence = validateReview(input.reviewEvidence, record.observation!); }
      catch (error) { throw new CatalogRequestError(error instanceof Error ? error.message : "Invalid review", 400); }
    }
    const previous = record.approvalStatus;
    record.approvalStatus = input.status;
    if (input.status === "approved" && record.observation) {
      record.approvedFingerprint = groupFingerprint(record.observation);
    }
    record.latest = reclassify(record, this.identity, input.nowUnix);
    await this.store.saveWithApproval(record, {
      id: randomUUID(),
      groupAddress: input.groupAddress,
      actor: input.actor,
      atUnix: input.nowUnix,
      previousStatus: previous,
      newStatus: input.status,
      rulesNote: input.rulesNote,
      riskNote: input.riskNote,
      fingerprint: record.approvedFingerprint ?? record.latest?.fingerprint ?? "",
      reviewEvidence,
    });
    return { ...record, decisionVersion: record.decisionVersion + 1 };
  }

  /**
   * Records a price pass that did not finish. One missed pass is normal on a public RPC endpoint and the
   * previous prices are still young, so trading is only reported as suspended once they are older than the grace.
   */
  noteMissedAttempt(nowUnix: number, reason: string, graceSeconds: number): void {
    const last = this.health.lastSuccessUnix;
    if (last !== null && nowUnix - last <= graceSeconds && !this.health.tradingSuspended) { this.health.lastAttemptUnix = nowUnix; return; }
    this.noteAttempt(nowUnix, true, reason);
  }

  noteAttempt(nowUnix: number, suspended: boolean, reason: string | null): void {
    this.health.lastAttemptUnix = nowUnix;
    this.health.tradingSuspended = suspended;
    this.health.reason = reason;
    if (!suspended) this.health.lastSuccessUnix = nowUnix;
  }
}

function reclassify(
  record: CatalogRecord,
  identity: { programId: string; collateralMint: string },
  nowUnix: number,
): CatalogDecision | null {
  if (!record.observation) return record.latest;
  return classifyGroup(record.observation, {
    ...identity,
    nowUnix,
    source: record.source,
    approval: record.approvalStatus,
    approvedFingerprint: record.approvedFingerprint,
    quoteValidated: false,
    chainHalted: false,
    accountMissing: record.latest?.reasons.includes("account_missing") ?? false,
  });
}

function emptyRecord(groupAddress: string, source: SourceClassification): CatalogRecord {
  return {
    groupAddress,
    programId: "",
    authority: "",
    groupId: "",
    name: "",
    outcomeLabels: [],
    legAddresses: [],
    startUnix: 0,
    endUnix: 0,
    source,
    approvalStatus: "candidate",
    decisionVersion: 0,
    approvedFingerprint: null,
    observation: null,
    latest: {
      integrityOk: false,
      executable: false,
      lane: "regular",
      reasons: ["unobserved", "unapproved", "quote_unvalidated"],
      fingerprint: "",
      observedAtUnix: 0,
      slot: "",
    },
    quote: null,
  };
}
