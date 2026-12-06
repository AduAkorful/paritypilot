import { outcomeCountWord, supportedOutcomeCount } from "@paritypilot/domain";
import { creatorBlocksListing, groupFingerprint, REGULAR_CUTOFF_SECONDS, type CreatorRecord, type MarketReview, type ObservedGroup } from "@paritypilot/domain";
import { CatalogRequestError, type CatalogService } from "./service.js";
import type { ApprovalEvent, CatalogRecord } from "./store.js";

/** Recorded as the actor on approvals made by the automatic checks, so they are never mistaken for an operator's review. */
export const AUTOMATIC_REVIEW_ACTOR = "paritypilot:automatic-checks-v1";

/** A market this close to its trading cutoff is not worth listing. */
const MIN_TRADING_SECONDS = 60 * 60;
const MAX_LABEL_LENGTH = 80;
/** Every listed market is re-priced on the fast refresh, and pricing one takes real CPU time, so the number listed is bounded. */
const DEFAULT_LIVE_LIMIT = 12;

export type AutomaticBlocker =
  | "not_candidate"
  | "controlled_market"
  | "operator_decided"
  | "unobserved"
  | "integrity"
  | "closing_soon"
  | "labels"
  | "creator_overdue";

export function reviewedBy(event: Pick<ApprovalEvent, "actor">): "operator" | "automatic" {
  return event.actor === AUTOMATIC_REVIEW_ACTOR ? "automatic" : "operator";
}

/**
 * What the program guarantees for every group market, in words a trader can read.
 * `resolve_group` lets only the creating authority pick the winner; `resolve_group_leg` then settles
 * that leg YES and the others NO. `cancel_group_market` is authority-only, only after expiry, and
 * settles every leg NO. Nothing here says the creator's choice will be right or will happen at all.
 */
export function automaticReview(group: ObservedGroup): MarketReview {
  const count = group.legs.length, all = count === 2 ? "both" : `all ${outcomeCountWord(count)}`;
  const losers = count === 2 ? "the other" : `the other ${outcomeCountWord(count - 1)}`;
  return {
    resolutionModel: "exactly_one_yes_all_no_on_cancellation",
    authority: group.authority,
    deadlineUnix: group.endUnix,
    outcomes: group.legs.map(leg => ({ legAddress: leg.address, definition: leg.label.trim() })) as MarketReview["outcomes"],
    normalResolution: `After trading ends, the market's creator names one of the ${outcomeCountWord(count)} outcomes as the winner onchain. PREDICT's program then settles that outcome YES and ${losers} NO. Nobody at ParityPilot has checked how the creator decides the winner.`,
    settlementEvidence: "The result recorded onchain by PREDICT's program for this market group.",
    cancellationRules: `Only the creator can cancel, and only after trading ends. PREDICT's program then settles ${all} outcomes NO. If the creator neither names a winner nor cancels, nothing pays out until they do.`,
    expectedSettlement: null,
    settlementTimingSource: null,
  };
}

/** An operator's approval, suspension or rejection always outranks the automatic checks. */
function operatorDecided(events: readonly ApprovalEvent[]): boolean {
  return events.some(event => event.actor !== AUTOMATIC_REVIEW_ACTOR &&
    (event.newStatus !== "candidate" || (event.previousStatus !== "candidate" && event.previousStatus !== "absent")));
}

function labelsUsable(record: CatalogRecord): boolean {
  const labels = record.outcomeLabels.map(label => label.trim());
  return record.name.trim().length > 0 && supportedOutcomeCount(labels.length) &&
    labels.every(label => label.length > 0 && label.length <= MAX_LABEL_LENGTH) &&
    new Set(labels.map(label => label.toLowerCase())).size === labels.length;
}

export function automaticBlockers(record: CatalogRecord, events: readonly ApprovalEvent[], integrityOk: boolean, nowUnix: number, creator?: CreatorRecord): AutomaticBlocker[] {
  const blockers: AutomaticBlocker[] = [];
  if (record.approvalStatus !== "candidate") blockers.push("not_candidate");
  if (record.source === "controlled_demo") blockers.push("controlled_market");
  if (operatorDecided(events)) blockers.push("operator_decided");
  if (!record.observation) blockers.push("unobserved");
  if (!integrityOk) blockers.push("integrity");
  if (record.endUnix - REGULAR_CUTOFF_SECONDS - nowUnix < MIN_TRADING_SECONDS) blockers.push("closing_soon");
  if (!labelsUsable(record)) blockers.push("labels");
  // A creator who has left markets without a result gives no reason to expect one here.
  if (creator && creatorBlocksListing(creator)) blockers.push("creator_overdue");
  return blockers;
}

/**
 * Lists third-party markets that pass every check a program can make, without an operator's signature.
 * The approval itself goes through the same `decide` path as an operator's, so it still needs a fresh,
 * liquidity-verified quote on every outcome and a current, valid chain snapshot.
 */
export class AutomaticApproval {
  constructor(private readonly service: CatalogService, private readonly liveLimit = DEFAULT_LIVE_LIMIT) {}

  async run(nowUnix: number): Promise<string[]> {
    const records = await this.service.list();
    const creators = await this.service.creators(nowUnix);
    let live = records.filter(record => record.approvalStatus === "approved" && record.endUnix > nowUnix).length;
    const approved: string[] = [];
    // Soonest to close first, so a full list still shows the markets with the least time left to trade.
    for (const record of [...records].sort((a, b) => a.endUnix - b.endUnix)) {
      if (live >= this.liveLimit) break;
      if (record.approvalStatus !== "candidate" || !record.observation) continue;
      const integrityOk = this.service.currentDecision(record, nowUnix)?.integrityOk ?? false;
      const events = await this.service.approvals(record.groupAddress);
      if (automaticBlockers(record, events, integrityOk, nowUnix, creators.get(record.authority)).length > 0) continue;
      try {
        await this.service.decide({
          groupAddress: record.groupAddress,
          status: "approved",
          decisionVersion: record.decisionVersion,
          observedFingerprint: groupFingerprint(record.observation),
          reviewEvidence: automaticReview(record.observation),
          rulesNote: "Automatic checks: " + outcomeCountWord(record.observation.legs.length) + " complete outcomes on PREDICT's Devnet program, Devnet test USDC collateral, one shared expiry, unresolved, liquidity on every outcome, and at least an hour of trading left.",
          riskNote: "Not reviewed by a person. Outcome wording, whether the outcomes cover every result, and the creator's resolution are unverified.",
          actor: AUTOMATIC_REVIEW_ACTOR,
          nowUnix,
        });
        approved.push(record.groupAddress);
        live++;
      } catch (error) {
        // A quote that aged out or a record that changed mid-pass is retried on the next discovery.
        if (!(error instanceof CatalogRequestError)) throw error;
      }
    }
    return approved;
  }
}
