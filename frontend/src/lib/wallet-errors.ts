export const WALLET_DECLINED = "You declined the request in your wallet. Nothing was sent.";

/** True when the wallet reports that the person rejected or closed the approval prompt. */
export function isWalletRejection(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const record = error as { code?: unknown; name?: unknown; message?: unknown };
  if (record.code === 4001 || record.code === "ACTION_REJECTED") return true;
  if (typeof record.name === "string" && /Rejected|UserReject/i.test(record.name)) return true;
  return typeof record.message === "string" && /user rejected|rejected the request|declined|denied by user|user denied|request was cancel+ed|user cancel+ed|closed the (?:popup|window)/i.test(record.message);
}

/** Friendly message for a failed wallet action; keeps the original text for anything that is not a rejection. */
export function walletActionMessage(error: unknown, fallback: string): string {
  if (isWalletRejection(error)) return WALLET_DECLINED;
  // The Devnet network sometimes refuses a read because too many arrived at once; its raw reply is not for the holder.
  if (error instanceof Error && /\b429\b|rate limit/i.test(error.message)) return "Solana Devnet is busy right now. Nothing was sent. Wait a few seconds and try again.";
  return error instanceof Error && error.message ? error.message : fallback;
}
