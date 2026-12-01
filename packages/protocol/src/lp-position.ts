import { lpSharePercentage, type WalletLpPosition } from "@paritypilot/domain";
import type { LpPositionAccount, MarketAccount, PmAmmClient } from "@pm-amm/sdk";
import { PublicKey, type AccountInfo } from "@solana/web3.js";
import { assertDevnetSendAllowed, type NetworkConfig } from "./network.js";

const uint = (value: { toString(): string }, bits: bigint) => {
  const raw = value.toString();
  if (!/^(0|[1-9]\d*)$/.test(raw) || BigInt(raw) >= (1n << bits)) throw new Error("Invalid LP account amount");
  return raw;
};
function decodePosition(client: PmAmmClient, wallet: PublicKey, market: PublicKey, address: PublicKey, marketInfo: AccountInfo<Buffer> | null, positionInfo: AccountInfo<Buffer> | null, slot: string, observedAtUnix: number): WalletLpPosition {
  if (!marketInfo || !marketInfo.owner.equals(client.programId)) throw new Error("Market account unavailable or wrong owner");
  const marketAccount = client.program.coder.accounts.decode("market", marketInfo.data) as MarketAccount;
  if (!marketAccount.collateralMint.equals(client.collateralMint)) throw new Error("Market collateral mismatch");
  const totalShares = uint(marketAccount.totalLpShares, 128n);
  const base = { wallet: wallet.toBase58(), market: market.toBase58(), positionAddress: address.toBase58(), slot, observedAtUnix, totalShares, executionEnabled: false as const };
  if (!positionInfo) return { ...base, status: "absent" as const, position: null };
  if (!positionInfo.owner.equals(client.programId)) throw new Error("LP position has wrong owner");
  const position = client.program.coder.accounts.decode("lpPosition", positionInfo.data) as LpPositionAccount;
  if (!position.owner.equals(wallet) || !position.market.equals(market)) throw new Error("LP position identity mismatch");
  const shares = uint(position.shares, 128n);
  if (BigInt(shares) > BigInt(totalShares)) throw new Error("LP shares exceed market total");
  return { ...base, status: "present" as const, position: { shares, sharePercentage: lpSharePercentage(BigInt(shares), BigInt(totalShares)), collateralDepositedMicro: uint(position.collateralDeposited, 64n), excessYesMicro: uint(position.excessYes, 64n), excessNoMicro: uint(position.excessNo, 64n) } };
}
/** Read a bounded market page at one finalized bank. A bad market or PDA remains unavailable, never absent. */
export async function readLpPositions(client: PmAmmClient, network: NetworkConfig, wallet: PublicKey, markets: PublicKey[]) {
  if (markets.length < 1 || markets.length > 40 || new Set(markets.map(m => m.toBase58())).size !== markets.length) throw new Error("LP page must contain 1–40 distinct markets");
  assertDevnetSendAllowed({ ...network, genesisHash: await client.connection.getGenesisHash() });
  if (client.programId.toBase58() !== network.programId || client.collateralMint.toBase58() !== network.collateralMint) throw new Error("SDK identity mismatch");
  const addresses = markets.map(market => client.lpPosition(market, wallet));
  const observedAtUnix = Math.floor(Date.now() / 1000);
  const snapshot = await client.connection.getMultipleAccountsInfoAndContext(markets.flatMap((market, i) => [market, addresses[i]!]), { commitment: "finalized" });
  if (!Number.isSafeInteger(snapshot.context.slot) || snapshot.context.slot < 0 || snapshot.value.length !== markets.length * 2) throw new Error("Invalid LP observation context");
  const slot = String(snapshot.context.slot);
  return { wallet: wallet.toBase58(), slot, observedAtUnix, rows: markets.map((market, i) => {
    try { return decodePosition(client, wallet, market, addresses[i]!, snapshot.value[2*i]!, snapshot.value[2*i+1]!, slot, observedAtUnix); }
    catch { return { wallet: wallet.toBase58(), market: market.toBase58(), positionAddress: addresses[i]!.toBase58(), slot, observedAtUnix, status: "unavailable" as const, position: null, executionEnabled: false as const }; }
  }) };
}
/** Strict single-position read retains errors for callers that need a precise diagnostic. */
export async function readLpPosition(client: PmAmmClient, network: NetworkConfig, wallet: PublicKey, market: PublicKey): Promise<WalletLpPosition> {
  assertDevnetSendAllowed({ ...network, genesisHash: await client.connection.getGenesisHash() });
  if (client.programId.toBase58() !== network.programId || client.collateralMint.toBase58() !== network.collateralMint) throw new Error("SDK identity mismatch");
  const address = client.lpPosition(market, wallet), observedAtUnix = Math.floor(Date.now() / 1000);
  const snapshot = await client.connection.getMultipleAccountsInfoAndContext([market, address], { commitment: "finalized" });
  if (!Number.isSafeInteger(snapshot.context.slot) || snapshot.context.slot < 0 || snapshot.value.length !== 2) throw new Error("Invalid LP observation context");
  return decodePosition(client, wallet, market, address, snapshot.value[0]!, snapshot.value[1]!, String(snapshot.context.slot), observedAtUnix);
}
