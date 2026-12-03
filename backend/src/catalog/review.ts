import type { ObservedGroup } from "@paritypilot/domain";

export type { MarketReview as ReviewEvidence } from "@paritypilot/domain";
import type { MarketReview as ReviewEvidence } from "@paritypilot/domain";
export function validateReview(value: unknown, group: ObservedGroup): ReviewEvidence {
  if (!value || typeof value !== "object") throw new Error("Approval requires structured review evidence.");
  const r = value as ReviewEvidence;
  const text = (v: unknown) => typeof v === "string" && v.trim().length > 0 && v.length <= 8000;
  if (r.authority !== group.authority || r.deadlineUnix !== group.endUnix || !Array.isArray(r.outcomes) || r.outcomes.length !== 3 || r.outcomes.some((o, i) => !o || o.legAddress !== group.legs[i]?.address || !text(o.definition)) || new Set(r.outcomes.map(o => o.definition.trim())).size !== 3 || ![r.normalResolution, r.settlementEvidence, r.cancellationRules].every(text)) throw new Error("Review evidence must match the authority, deadline and three leg definitions, and explain normal resolution, settlement evidence and cancellation.");
  try { const url = new URL(r.rulesSource); if (url.protocol !== "https:" || url.username || url.password) throw new Error(); } catch { throw new Error("A public HTTPS rules source is required."); }
  if ((r.expectedSettlement !== undefined && r.expectedSettlement !== null && !text(r.expectedSettlement)) || (r.settlementTimingSource !== undefined && r.settlementTimingSource !== null && !text(r.settlementTimingSource))) throw new Error("Settlement timing and its source must be supplied together.");
  if (Boolean(r.expectedSettlement) !== Boolean(r.settlementTimingSource)) throw new Error("Settlement timing and its source must be supplied together.");
  if (r.resolutionModel !== undefined && r.resolutionModel !== "exactly_one_yes_all_no_on_cancellation") throw new Error("Unsupported reviewed resolution model.");
  return { ...(r.resolutionModel ? { resolutionModel: r.resolutionModel } : {}), authority: r.authority, deadlineUnix: r.deadlineUnix, outcomes: r.outcomes.map(o => ({ legAddress: o.legAddress, definition: o.definition.trim() })) as ReviewEvidence["outcomes"], normalResolution: r.normalResolution.trim(), settlementEvidence: r.settlementEvidence.trim(), cancellationRules: r.cancellationRules.trim(), rulesSource: r.rulesSource, expectedSettlement: r.expectedSettlement?.trim() ?? null, settlementTimingSource: r.settlementTimingSource?.trim() ?? null };
}
