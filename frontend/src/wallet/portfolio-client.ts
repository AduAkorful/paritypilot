import { PublicKey } from "@solana/web3.js";
import { QUOTE_MAX_AGE_SECONDS, SETTLEMENT_MAX_AGE_SECONDS, type PortfolioPosition, type WalletExitEstimate, type WalletMarketDiscovery, type WalletActivity, type WalletPositions } from "@paritypilot/domain";
import { requestPortfolioAction } from "./portfolio-auth";

type Session = Omit<Parameters<typeof requestPortfolioAction>[0], "body"> & { isCurrent: () => boolean };

async function read(session: Session, body: Record<string, unknown>): Promise<unknown> {
  if (session.signal.aborted || !session.isCurrent()) throw new Error("Wallet session changed.");
  const result: unknown = await requestPortfolioAction({ ...session, body });
  if (session.signal.aborted || !session.isCurrent() || !result || typeof result !== "object" ||
      !("wallet" in result) || result.wallet !== session.wallet) {
    throw new Error("Portfolio response no longer matches the wallet session.");
  }
  return result;
}

export async function readWalletPositions(
  session: Session, cursors: { marketCursor?: string; basketCursor?: string } = {},
): Promise<WalletPositions> {
  const result = await read(session, { ...cursors, action: "positions" }) as WalletPositions;
  if (!Array.isArray(result.markets) || !Array.isArray(result.baskets) || result.coverage?.historyIncomplete !== true || result.walletTotals !== null) {
    throw new Error("Wallet positions response is malformed.");
  }
  return result;
}

export async function readWalletActivity(session: Session, cursor?: string): Promise<WalletActivity> {
  const result = await read(session, { action: "activity", cursor }) as WalletActivity;
  if (!Array.isArray(result.entries) || !Array.isArray(result.unresolvedAttempts) ||
      result.coverage !== "provided_receipts_only" || result.historyIncomplete !== true || result.walletTotals !== null ||
      new Set(result.entries.map(entry => entry.signature)).size !== result.entries.length) {
    throw new Error("Wallet activity response is malformed.");
  }
  return result;
}

export function positionObservationIsCurrent(position: PortfolioPosition, nowUnix: number): boolean {
  const observed = position.observedAtUnix;
  return observed !== null && Number.isSafeInteger(observed) && Number.isSafeInteger(nowUnix) &&
    nowUnix >= observed && nowUnix - observed <= SETTLEMENT_MAX_AGE_SECONDS;
}

function canonicalAddress(value: string) {
  if (new PublicKey(value).toBase58() !== value) throw new Error("Expected a canonical Solana address.");
  return value;
}

export async function discoverWalletMarkets(session: Session, cursor?: string): Promise<WalletMarketDiscovery> {
  const result = await read(session, {
    action: "discover", cursor: cursor === undefined ? undefined : canonicalAddress(cursor),
  }) as WalletMarketDiscovery;
  if (result.coverage !== "current_catalog_and_tracked_markets" || result.historyIncomplete !== true ||
      result.executionEnabled !== false || !Array.isArray(result.markets) ||
      (result.nextCursor !== null && (typeof result.nextCursor !== "string" || result.nextCursor <= (cursor ?? ""))) ||
      (result.inventoryUnavailable && (result.inventoryObservedSlot !== null || result.unmatchedMintCount !== null))) {
    throw new Error("Market discovery response is malformed.");
  }
  return result;
}

export async function readWalletExitEstimate(
  session: Session, selection: { market: string; mint: string },
): Promise<WalletExitEstimate> {
  const { market, mint } = selection;
  const result = await read(session, { action: "exit_quote", market: canonicalAddress(market), mint: canonicalAddress(mint) }) as WalletExitEstimate;
  if (result.market !== market || result.mint !== mint || result.executionEnabled !== false ||
      result.independentScenario !== true) throw new Error("Exit estimate did not match the selected outcome.");
  if (result.status === "unavailable" && typeof result.reason === "string") return result;
  if (result.status === "simulated" && result.sourceSlot === result.simulationSlot &&
      Number.isSafeInteger(result.quotedAtUnix) && result.validUntilUnix === result.quotedAtUnix + QUOTE_MAX_AGE_SECONDS &&
      result.historyIncomplete === true && !("unsignedTransaction" in result)) return result;
  throw new Error("Exit estimate response is malformed.");
}
