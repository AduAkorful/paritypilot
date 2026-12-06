import { MAX_OUTCOMES, validLegIndex } from "@paritypilot/domain";
import { PublicKey } from "@solana/web3.js";
import type { WalletMarketSelection, WalletSettlement } from "@paritypilot/domain";
import { walletSettlementMessage, type WalletSettlementChallenge } from "@paritypilot/domain/wallet-settlement";
import { readChallengeMessage } from "./read-auth";
import { requestWalletPurpose } from "./basket-auth";
export function settlementChallengeMessage(c: WalletSettlementChallenge, expected: { wallet: string; audience: string; bodyHash: string }, now = Date.now()) {
  readChallengeMessage(c, expected, now);
  return walletSettlementMessage(c);
}
export async function requestWalletSettlement(input: { backend: string; wallet: string; group: string; market: string; legIndex: number; signal: AbortSignal; sign: (message: string) => Promise<Uint8Array>; isCurrent?: () => boolean }) {
  return requestWalletPurpose({ ...input, body: { action: "read", group: input.group, market: input.market, legIndex: input.legIndex } }, { challengePath: "/wallet/settlement/challenge", path: "/wallet/settlement", message: settlementChallengeMessage });
}
export function currentSettlementRead(resultSession: object | null, currentSession: { publicKey: string } | null, result: { wallet: string; group: string; market: string; legIndex: number }, selected: { group: string; market: string; legIndex: number }): boolean {
  return currentSession !== null && resultSession === currentSession && result.wallet === currentSession.publicKey && result.group === selected.group && result.market === selected.market && result.legIndex === selected.legIndex;
}
export function settlementReadFresh(validUntilUnix: number | undefined, observedAtUnix: number | null, nowUnix: number): boolean {
  return typeof observedAtUnix === "number" && Number.isSafeInteger(observedAtUnix) && Number.isSafeInteger(validUntilUnix) && observedAtUnix <= nowUnix && nowUnix <= validUntilUnix! && validUntilUnix! - observedAtUnix <= 15;
}

type SettlementSession = Omit<Parameters<typeof requestWalletPurpose>[0], "body"> & { isCurrent: () => boolean };

export async function readWalletSettlement(session: SettlementSession, selection: WalletMarketSelection): Promise<WalletSettlement> {
  const { group, market, legIndex } = selection;
  if (!validLegIndex(legIndex, MAX_OUTCOMES) || new PublicKey(group).toBase58() !== group || new PublicKey(market).toBase58() !== market) {
    throw new Error("A canonical group, market and leg index are required.");
  }
  const result = await requestWalletSettlement({ ...session, ...selection }) as WalletSettlement;
  if (result?.wallet !== session.wallet || result.group !== group || result.market !== market || result.legIndex !== legIndex ||
      !Array.isArray(result.claimBlockers)) throw new Error("Settlement response did not match the wallet and market selection.");
  if (result.observedAtUnix === null && result.snapshot === null && result.preview === null &&
      !result.claimEnabled && result.status === "data_unavailable") return result;
  if (result.observedAtUnix !== null && result.commitment === "finalized" && result.snapshot?.legIndex === legIndex &&
      result.snapshot.observedAtUnix === result.observedAtUnix && typeof result.snapshot.minContextSlot === "string" &&
      result.preview?.hypothetical === true && result.historyIncomplete === true) return result;
  throw new Error("Settlement response is malformed.");
}
