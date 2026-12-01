import { musdc } from "./surplus.js";
import { reconcileHoldings, type LedgerProjection } from "./ledger.js";
export type ExitSimulation = {
  mint: string; quantityMicro: string; quotedOutputMicro: string; minimumOutputMicro: string;
  beforeCollateralMicro: string; afterCollateralMicro: string; afterInputMicro: string;
  beforeOtherMicro: string; afterOtherMicro: string; sourceSlot: string; quotedAtUnix: number;
};
/** A one-mint full-wallet sell scenario; estimates for different mints cannot be summed. */
export function valueSimulatedExit(input: ExitSimulation, projection: LedgerProjection, throughSlot: bigint, nowUnix: number) {
  const parse = (s: string) => { if (!/^\d+$/.test(s)) throw new Error("Invalid exit amount"); return BigInt(s); };
  const quantity = parse(input.quantityMicro), proceeds = parse(input.afterCollateralMicro) - parse(input.beforeCollateralMicro);
  const minimum = parse(input.minimumOutputMicro), expected = parse(input.quotedOutputMicro);
  if (!input.mint || quantity <= 0n || minimum <= 0n || expected < minimum || proceeds < minimum || parse(input.afterInputMicro) !== 0n || parse(input.beforeOtherMicro) !== parse(input.afterOtherMicro)) throw new Error("Exit simulation does not reconcile to its quote");
  if (!Number.isSafeInteger(input.quotedAtUnix) || !Number.isSafeInteger(nowUnix) || !/^\d+$/.test(input.sourceSlot)) throw new Error("Invalid exit observation");
  if (input.quotedAtUnix > nowUnix || nowUnix - input.quotedAtUnix > 5) throw new Error("Exit quote expired");
  const observation = { mint: input.mint, slot: input.sourceSlot, quantity: { amount: quantity, decimals: 6, symbol: "OUTCOME" } };
  const holding = reconcileHoldings(projection, [observation], throughSlot)[0]!;
  if (!holding.quantity) throw new Error("Exit observation predates ledger");
  const cost = holding.status === "matched" ? holding.remainingCost : null;
  return { quantity: observation.quantity, expectedProceeds: musdc(expected), minimumProceeds: musdc(minimum), simulatedProceeds: musdc(proceeds), remainingCost: cost, estimatedUnrealizedResult: cost ? musdc(proceeds - cost.amount) : null, costBasisStatus: cost ? "known" : "unknown", validUntilUnix: input.quotedAtUnix + 5 };
}
