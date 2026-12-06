import type { PmAmmClient } from "@pm-amm/sdk";
import { PublicKey } from "@solana/web3.js";
import { AccountLayout, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import type { NetworkConfig } from "./network.js";
import { assertClusterForMonitoring } from "./cluster-check.js";
/** Current owned SPL token mints only; closed accounts and past holdings are not discovered. */
export async function readWalletTokenInventory(client: PmAmmClient, network: NetworkConfig, wallet: PublicKey) {
  await assertClusterForMonitoring(client.connection, network);
  if (client.programId.toBase58() !== network.programId || client.collateralMint.toBase58() !== network.collateralMint) throw new Error("SDK identity mismatch");
  const result = await client.connection.getTokenAccountsByOwner(wallet, { programId: TOKEN_PROGRAM_ID }, { commitment: "finalized" });
  if (!Number.isSafeInteger(result.context.slot) || result.context.slot < 0) throw new Error("Invalid inventory context");
  const mints = new Set<string>(), seen = new Set<string>();
  for (const row of result.value.slice(0, 4096)) {
    if (seen.has(row.pubkey.toBase58()) || !row.account.owner.equals(TOKEN_PROGRAM_ID) || row.account.data.length !== AccountLayout.span) throw new Error("Invalid owned token account");
    seen.add(row.pubkey.toBase58()); const token = AccountLayout.decode(row.account.data);
    if (!token.owner.equals(wallet) || ![1, 2].includes(token.state)) throw new Error("Invalid inventory token owner/state");
    if (token.amount > 0n) mints.add(token.mint.toBase58());
  }
  return { slot: String(result.context.slot), positiveMints: [...mints], truncated: result.value.length > 4096 };
}
