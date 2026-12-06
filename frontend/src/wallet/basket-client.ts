import { supportedOutcomeCount } from "@paritypilot/domain";
import { manualBasketStatus, validTrackingBudget, type TrackedBasket, type TrackedBasketInspection, type TrackedBasketList } from "@paritypilot/domain";
import type { ManualLegPreview } from "@paritypilot/protocol";
import { requestBasketTracking } from "./basket-auth";
import { isSolanaAddress } from "@/lib/solana-address";

type Session = Omit<Parameters<typeof requestBasketTracking>[0], "body"> & { isCurrent: () => boolean };
type FirstLegPreview = ManualLegPreview & { id: string; version: number; executionEnabled: false };

function matchesBasket(result: TrackedBasket | null, wallet: string) {
  return result?.wallet === wallet && result.executionEnabled === false &&
    result.basket?.wallet === wallet && result.basket.id === result.id &&
    supportedOutcomeCount(result.basket.legs?.length ?? 0) && Array.isArray(result.attempts) &&
    Number.isSafeInteger(result.version) && result.version >= 0 &&
    (manualBasketStatus(result.basket) === result.status || (result.status === "pending" &&
      new Set(result.attempts.filter(attempt => ["broadcasting", "submitted", "unknown"].includes(attempt.state))
        .map(attempt => attempt.leg)).size === result.basket.legs.filter(leg => leg.status !== "skipped").length));
}

async function readBasket<T extends TrackedBasket>(session: Session, body: Record<string, unknown>): Promise<T> {
  const result = await requestBasketTracking({ ...session, body }) as T;
  if (!matchesBasket(result, session.wallet) || (body.id !== undefined && result.id !== body.id)) {
    throw new Error("Basket response did not match the selected wallet and plan.");
  }
  return result;
}

export async function listTrackedBaskets(session: Session): Promise<TrackedBasketList> {
  const result = await requestBasketTracking({ ...session, body: { action: "list" } }) as TrackedBasketList;
  if (result?.wallet !== session.wallet || result.executionEnabled !== false || !Array.isArray(result.baskets) ||
      result.baskets.some(basket => !matchesBasket(basket, session.wallet))) {
    throw new Error("Basket list did not match the selected wallet.");
  }
  return result;
}

export async function trackManualBasket(session: Session, input: {
  requestId: string; groupAddress: string; budgetMicro: bigint; acknowledgeManualRisk: true; strategy?: "yes" | "no"; yesRiskReviewVersion?: number;
  /** Set together to record a position that backs one outcome instead of a basket. */
  targetLeg?: number; minWinPayoutMicro?: bigint;
}): Promise<TrackedBasket> {
  const { requestId, groupAddress, budgetMicro, acknowledgeManualRisk } = input;
  if (!isSolanaAddress(groupAddress) || !validTrackingBudget(budgetMicro.toString()) || acknowledgeManualRisk !== true) {
    throw new Error("A valid market, budget, and manual risk acknowledgement are required.");
  }
  const result = await readBasket(session, {
    action: "create", requestId, groupAddress, budgetMicro: budgetMicro.toString(), acknowledgeManualRisk, strategy: input.strategy, yesRiskReviewVersion: input.yesRiskReviewVersion,
    ...(input.targetLeg === undefined ? {} : { targetLeg: input.targetLeg, minWinPayoutMicro: input.minWinPayoutMicro?.toString() }),
  });
  if (result.groupAddress !== groupAddress || result.budgetMicro !== budgetMicro.toString() || (result.strategy ?? "no") !== (input.strategy ?? "no") ||
      (result.targetLeg ?? null) !== (input.targetLeg ?? null)) {
    throw new Error("Basket response did not match the selected market and budget.");
  }
  return result;
}

async function inspect(session: Session, id: string, action: "inspect" | "reconcile"): Promise<TrackedBasketInspection> {
  const result = await readBasket<TrackedBasketInspection>(session, { action, id });
  const { position } = result;
  if (position?.coverage !== "provided_receipts_only" || position.liquidationValue !== null ||
      !Number.isSafeInteger(position.observedAtUnix) || position.holdings?.length !== result.basket.legs.length ||
      position.holdings.some((leg, index) => leg.market !== result.basket.legs[index]?.address)) {
    throw new Error("Basket balances did not match the selected legs.");
  }
  return result;
}

export function inspectTrackedBasket(session: Session, id: string): Promise<TrackedBasketInspection> {
  return inspect(session, id, "inspect");
}

export function reconcileTrackedBasket(session: Session, id: string): Promise<TrackedBasketInspection> {
  return inspect(session, id, "reconcile");
}

export function stopTrackedBasket(session: Session, id: string, version: number): Promise<TrackedBasket> {
  return readBasket(session, { action: "stop", id, version });
}

export async function previewFirstBasketLeg(session: Session, id: string, version: number): Promise<FirstLegPreview> {
  const result = await requestBasketTracking({ ...session, body: { action: "preview_first_leg", id, version } }) as FirstLegPreview;
  if (result?.id !== id || result.version !== version || result.wallet !== session.wallet ||
      result.legIndex !== 0 || result.executionEnabled !== false || result.simulationOnly !== true ||
      !Number.isSafeInteger(result.expiresAtMs) || Date.now() >= result.expiresAtMs) {
    throw new Error("Basket preview expired or did not match the selected basket.");
  }
  return result;
}

export async function readBasketExitEstimate(session: Session, id: string, version: number) {
  const result = await requestBasketTracking({ ...session, body: { action: "estimate_basket_exit", id, version } }) as {
    id: string; version: number; wallet: string; executionEnabled: false; expiresAtMs: number;
    minimumProceedsMicro: string; simulatedProceedsMicro: string; networkFeeLamports: string;
    minimumIfHeldMicro: string | null; cancelledIfHeldMicro: string | null;
  };
  if (result.id !== id || result.wallet !== session.wallet || result.version !== version || result.executionEnabled !== false ||
      !Number.isSafeInteger(result.expiresAtMs) ||
      ![result.minimumProceedsMicro, result.simulatedProceedsMicro, result.networkFeeLamports].every(value => typeof value === "string" && /^\d+$/.test(value))) {
    throw new Error("Exit estimate did not match the requested basket.");
  }
  return result;
}
