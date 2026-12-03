import { DEFAULT_BUDGET_MICRO, type GroupQuote, type ObservedGroup } from "@paritypilot/domain";

/** Synthetic default-budget quote for isolated catalog tests. */
export function reviewQuoteFixture(group: ObservedGroup): { groupAddress: string; quote: GroupQuote } {
  return {
    groupAddress: group.groupAddress,
    quote: {
      budgetMicro: DEFAULT_BUDGET_MICRO.toString(),
      quotedAtUnix: group.observedAtUnix,
      observationSlot: group.slot,
      liquidityVerified: true,
      eligible: false,
      reason: null,
      protectedSurplusMicro: "-1",
      optimisticSurplusMicro: "1",
      yesPrices: [0.4, 0.4, 0.4],
      yesPriceSum: 1.2,
      drift: 0.2,
      solFeeLamports: null,
      solFeeNote: "not measured",
      simulated: false,
    },
  };
}
