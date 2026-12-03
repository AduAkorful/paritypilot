export type WalletKind = "guest" | "phantom" | "external";
export type WalletConnectionState = "connected" | "wrong_network";

/** Public wallet facts. This object must not gain a secret field. */
export type WalletSession = {
  publicKey: string;
  kind: WalletKind;
  cluster: "devnet";
  connectionState: WalletConnectionState;
  walletName?: string;
};

export type PendingWalletAction = {
  id: string;
  walletPublicKey: string;
};

/** Chain balances stay in integer units. A missing token account is null, not zero. */
export type SeparatedBalances = {
  solLamports: bigint;
  musdcMicro: bigint | null;
};

/** Sends stay off until a wallet-specific devnet proof passes. A builder result does not flip this. */
export const SENDS_ENABLED = false;

export function toPublicSession(publicKey: string, kind: WalletKind): WalletSession {
  return { publicKey, kind, cluster: "devnet", connectionState: "connected" };
}

/**
 * A different wallet, or no wallet, drops unapproved actions.
 * The same wallet keeps only actions that already name that address.
 */
export function pendingAfterWalletChange(
  previous: WalletSession | null,
  next: WalletSession | null,
  pending: readonly PendingWalletAction[],
): PendingWalletAction[] {
  if (!next || !previous) return [];
  if (previous.publicKey !== next.publicKey || previous.kind !== next.kind || previous.connectionState !== next.connectionState) return [];
  return pending.filter((action) => action.walletPublicKey === next.publicKey);
}

export function formatLamports(lamports: bigint): string {
  return formatScaled(lamports, 9);
}

export function formatMusdcMicro(micro: bigint): string {
  return formatScaled(micro, 6);
}

export function sendRefusal(input: {
  cluster: string;
  programId: string;
  collateralMint: string;
  session: WalletSession | null;
  expectedProgramId: string;
  expectedCollateralMint: string;
}): string {
  if (input.cluster !== "devnet") return "Refusing a send because the cluster is not devnet.";
  if (input.programId !== input.expectedProgramId) return "Refusing a send for a program other than PREDICT.";
  if (input.collateralMint !== input.expectedCollateralMint) {
    return "Refusing a send because the collateral is not devnet mUSDC.";
  }
  if (!input.session || input.session.connectionState !== "connected" || input.session.cluster !== "devnet") {
    return "Refusing a send without a connected devnet wallet.";
  }
  return "Sends stay off until a wallet-specific devnet proof passes.";
}

export function canRequestFunds(input: { inFlight: boolean; retryAfterUnix: number | null; nowUnix: number }): boolean {
  if (input.inFlight) return false;
  if (input.retryAfterUnix !== null && input.nowUnix < input.retryAfterUnix) return false;
  return true;
}

function formatScaled(value: bigint, decimals: number): string {
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  const scale = 10n ** BigInt(decimals);
  const whole = absolute / scale;
  const fraction = (absolute % scale).toString().padStart(decimals, "0").replace(/0+$/, "");
  const text = fraction.length > 0 ? `${whole}.${fraction}` : `${whole}`;
  return negative ? `-${text}` : text;
}
