import { AccountLayout, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { type Commitment, type PublicKey } from "@solana/web3.js";
import type { SeparatedBalances } from "@paritypilot/domain/wallet";

export type BalanceConnection = {
  getBalance(publicKey: PublicKey, commitment?: Commitment): Promise<number>;
  getAccountInfo(publicKey: PublicKey, commitment?: Commitment): Promise<{ data: Uint8Array } | null>;
};

/** SOL stays in lamports. mUSDC is the associated-account balance, or null when that account is absent. */
export async function readOwnerBalances(
  connection: BalanceConnection,
  owner: PublicKey,
  mint: PublicKey,
  commitment: Commitment = "confirmed",
): Promise<SeparatedBalances> {
  const solLamports = lamportsFromNumber(await connection.getBalance(owner, commitment));
  const ata = getAssociatedTokenAddressSync(mint, owner);
  const info = await connection.getAccountInfo(ata, commitment);
  if (!info) return { solLamports, musdcMicro: null };
  try {
    const decoded = AccountLayout.decode(Uint8Array.from(info.data));
    return { solLamports, musdcMicro: decoded.amount };
  } catch {
    return { solLamports, musdcMicro: null };
  }
}

function lamportsFromNumber(value: number): bigint {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error("SOL balance could not be read as lamports.");
  }
  return BigInt(value);
}
