import { PublicKey } from "@solana/web3.js";
import { SETTLEMENT_MAX_AGE_SECONDS, type WalletLpDirectoryPage, type WalletLpPosition } from "@paritypilot/domain";
import { requestPortfolioAction } from "./portfolio-auth";

type Session = Omit<Parameters<typeof requestPortfolioAction>[0], "body"> & { isCurrent: () => boolean };
const unsigned = (value: unknown): value is string => typeof value === "string" && /^(0|[1-9]\d*)$/.test(value);
const count = (value: number) => Number.isSafeInteger(value) && value >= 0;

function canonicalAddress(value: string) {
  if (new PublicKey(value).toBase58() !== value) throw new Error("Expected a canonical Solana market address.");
  return value;
}

async function read<T extends { wallet: string; executionEnabled: false }>(session: Session, body: Record<string, unknown>): Promise<T> {
  const assertCurrent = () => {
    if (session.signal.aborted || !session.isCurrent()) throw new Error("Wallet session changed.");
  };
  assertCurrent();
  const result = await requestPortfolioAction({
    ...session, body, sign: async message => {
      assertCurrent();
      const signature = await session.sign(message);
      assertCurrent();
      return signature;
    },
  }) as T;
  assertCurrent();
  if (result?.wallet !== session.wallet || result.executionEnabled !== false) {
    throw new Error("Liquidity response did not match the selected wallet.");
  }
  return result;
}

export async function readWalletLpPosition(session: Session, market: string): Promise<WalletLpPosition> {
  const result = await read<WalletLpPosition>(session, { action: "lp_position", market: canonicalAddress(market) });
  const validPosition = result.status === "absent" ? result.position === null :
    result.status === "present" && result.position && [
      result.position.shares, result.position.collateralDepositedMicro, result.position.excessYesMicro, result.position.excessNoMicro,
    ].every(unsigned);
  if (result.market !== market || !unsigned(result.slot) || !count(result.observedAtUnix) ||
      !unsigned(result.totalShares) || !validPosition) {
    throw new Error("Liquidity position response did not match the requested market.");
  }
  return result;
}

export async function readWalletLpDirectory(session: Session, cursor?: string): Promise<WalletLpDirectoryPage> {
  const result = await read<WalletLpDirectoryPage>(session, {
    action: "lp_discover", cursor: cursor === undefined ? undefined : canonicalAddress(cursor),
  });
  if (!Array.isArray(result.positions) || result.coverage !== "direct_lp_accounts_in_current_catalog" ||
      result.catalogMayChangeBetweenPages !== true ||
      ![result.scanned, result.absent, result.unavailableCount].every(count) ||
      result.scanned !== result.absent + result.unavailableCount + result.positions.length ||
      (result.scanned === 0 ? result.slot !== null || result.observedAtUnix !== null :
        !unsigned(result.slot) || result.observedAtUnix === null || !count(result.observedAtUnix)) ||
      (result.nextCursor !== null && (result.scanned === 0 || typeof result.nextCursor !== "string" || result.nextCursor <= (cursor ?? ""))) ||
      result.positions.some(position => typeof position.market !== "string" || position.market <= (cursor ?? ""))) {
    throw new Error("Liquidity discovery response is malformed.");
  }
  return result;
}

export function lpObservationIsCurrent(observation: { observedAtUnix: number | null }, nowUnix: number): boolean {
  const { observedAtUnix } = observation;
  return observedAtUnix !== null && count(observedAtUnix) && count(nowUnix) &&
    nowUnix >= observedAtUnix && nowUnix - observedAtUnix <= SETTLEMENT_MAX_AGE_SECONDS;
}
