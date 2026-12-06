import { MAX_OUTCOMES, supportedOutcomeCount, validLegIndex } from "@paritypilot/domain";
import type { GroupMarketAccount, MarketAccount, PmAmmClient } from "@pm-amm/sdk";
import type { ClaimAttemptState, GroupResolution, SettlementSnapshot } from "@paritypilot/domain";
import { AccountLayout, MintLayout, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import { assertDevnetSendAllowed, type NetworkConfig } from "./network.js";

/**
 * Read one group leg and both full wallet mint balances without signing.
 * Different context slots, unknown account layouts and non-ATA holdings fail closed.
 * The account decoder and PDA functions come from the installed SDK client.
 */
type SettlementReadArgs = {
  client: PmAmmClient; network: NetworkConfig; group: PublicKey; market: PublicKey;
  wallet: PublicKey; legIndex: number; claim: ClaimAttemptState;
};

/** Strict compatibility check retained for future claim preparation. */
export async function readSettlementSnapshot(args: SettlementReadArgs): Promise<SettlementSnapshot> {
  return (await readSettlement(args, false)).snapshot;
}

/** Finalized monitoring includes all holdings, while exposing claim incompatibilities. */
export async function readSettlementMonitoringSnapshot(args: Omit<SettlementReadArgs, "claim">) {
  return readSettlement({ ...args, claim: { kind: "none" } }, true);
}

const GENESIS_RECHECK_MS = 5 * 60_000;
const genesisVerified = new Map<string, number>();

async function readSettlement(args: SettlementReadArgs, monitoring: boolean) {
  const { client, group, market, wallet, legIndex } = args;
  if (!validLegIndex(legIndex, MAX_OUTCOMES)) throw new Error("Invalid leg index");
  const observedAtUnix = Math.floor(Date.now() / 1000);
  // A claim checks the cluster every time. A Portfolio read repeats this for every market it lists, and a
  // cluster's genesis hash never changes, so one successful check covers the endpoint for a few minutes.
  const endpoint = client.connection.rpcEndpoint;
  if (!monitoring || (genesisVerified.get(endpoint) ?? 0) < Date.now() - GENESIS_RECHECK_MS) {
    const genesisHash = await client.connection.getGenesisHash();
    assertDevnetSendAllowed({ ...args.network, genesisHash });
    genesisVerified.set(endpoint, Date.now());
  }
  if (!client.programId.equals(new PublicKey(args.network.programId)) || !client.collateralMint.equals(new PublicKey(args.network.collateralMint))) throw new Error("SDK network identity mismatch");
  const yesMint = client.yesMint(market);
  const noMint = client.noMint(market);
  if (yesMint.equals(noMint)) throw new Error("Outcome mints must be distinct");
  // Read concurrently to improve the chance that all responses use the same
  // bank at the chosen commitment. Retry the entire batch, never just the outlying response.
  const commitment = monitoring ? "finalized" as const : "confirmed" as const;
  const readBatch = () => Promise.all([
    client.connection.getMultipleAccountsInfoAndContext([group, market, yesMint, noMint], { commitment }),
    client.connection.getTokenAccountsByOwner(wallet, { mint: yesMint }, { commitment }),
    client.connection.getTokenAccountsByOwner(wallet, { mint: noMint }, { commitment }),
  ]);
  let batch = await readBatch();
  for (let attempt = 1; attempt < 3 && (batch[0].context.slot !== batch[1].context.slot || batch[0].context.slot !== batch[2].context.slot); attempt += 1) {
    batch = await readBatch();
  }
  const [result, yesAccounts, noAccounts] = batch;
  if (yesAccounts.context.slot !== result.context.slot || noAccounts.context.slot !== result.context.slot) throw new Error("Settlement reads have different context slots; retry");
  if (!Number.isSafeInteger(result.context.slot) || result.context.slot < 0) throw new Error("Invalid RPC context slot");
  const [groupInfo, marketInfo, yesMintInfo, noMintInfo] = result.value;
  if (!groupInfo || !marketInfo || !groupInfo.owner.equals(client.programId) || !marketInfo.owner.equals(client.programId)) throw new Error("Missing or wrong-owner market accounts");
  const groupAccount = client.program.coder.accounts.decode("groupMarket", groupInfo.data) as GroupMarketAccount;
  const marketAccount = client.program.coder.accounts.decode("market", marketInfo.data) as MarketAccount;
  if (!/^\d+$/.test(groupAccount.endTs.toString())) throw new Error("Invalid group expiry");
  const legKeys = groupAccount.legs.slice(0, groupAccount.legCount);
  if (!supportedOutcomeCount(groupAccount.legCount) || legKeys.length !== groupAccount.legCount || new Set(legKeys.map((key) => key.toBase58())).size !== legKeys.length || !legKeys[legIndex]?.equals(market)) throw new Error("Group leg membership mismatch");
  if (!marketAccount.group.equals(group) || !marketAccount.authority.equals(groupAccount.authority) || marketAccount.endTs.toString() !== groupAccount.endTs.toString() || !marketAccount.collateralMint.equals(client.collateralMint)) throw new Error("Market group or collateral mismatch");
  if (!marketAccount.yesMint.equals(yesMint) || !marketAccount.noMint.equals(noMint)) throw new Error("Market outcome mint mismatch");
  for (const info of [yesMintInfo, noMintInfo]) {
    if (!info || !info.owner.equals(TOKEN_PROGRAM_ID) || info.data.length !== MintLayout.span) throw new Error("Missing or invalid outcome mint");
    const mint = MintLayout.decode(info.data);
    if (!mint.isInitialized || mint.decimals !== 6) throw new Error("Invalid outcome mint decimals or state");
  }
  const resolution: GroupResolution = !groupAccount.resolved && groupAccount.winningLeg === 255
    ? { kind: "pending" }
    : groupAccount.resolved && groupAccount.winningLeg === 255
      ? { kind: "cancelled" }
      : groupAccount.resolved && validLegIndex(groupAccount.winningLeg, groupAccount.legCount)
        ? { kind: "normal", winningIndex: groupAccount.winningLeg }
        : (() => { throw new Error("Invalid group resolution state"); })();
  const side = marketAccount.winningSide === 0 ? null : marketAccount.winningSide === 1 ? "yes" : marketAccount.winningSide === 2 ? "no" : (() => { throw new Error("Invalid market winning side"); })();
  function balance(mint: PublicKey, rows: typeof yesAccounts.value) {
    const ata = getAssociatedTokenAddressSync(mint, wallet);
    let amount = 0n, nonAssociatedAmount = 0n;
    let frozenAccounts = 0;
    const seen = new Set<string>();
    for (const row of rows) {
      const key = row.pubkey.toBase58();
      if (seen.has(key) || !row.account.owner.equals(TOKEN_PROGRAM_ID) || row.account.data.length !== AccountLayout.span) throw new Error("Invalid token account");
      seen.add(key);
      const token = AccountLayout.decode(row.account.data);
      if (!token.owner.equals(wallet) || !token.mint.equals(mint) || ![1, 2].includes(token.state) || (!monitoring && token.state !== 1)) throw new Error("Token account owner, mint, or state mismatch");
      if (!row.pubkey.equals(ata) && token.amount > 0n) {
        if (!monitoring) throw new Error("Non-associated outcome tokens require consolidation before a full-wallet claim");
        nonAssociatedAmount += token.amount;
      }
      if (token.state === 2) frozenAccounts += 1;
      amount += token.amount;
    }
    return { quantity: { amount, decimals: 6, symbol: "OUTCOME" }, nonAssociatedAmount: { amount: nonAssociatedAmount, decimals: 6, symbol: "OUTCOME" }, frozenAccounts };
  }
  const yes = balance(yesMint, yesAccounts.value), no = balance(noMint, noAccounts.value);
  const snapshot: SettlementSnapshot = {
    group: resolution, legIndex, legCount: groupAccount.legCount,
    leg: { resolved: marketAccount.resolved, winningSide: side },
    yesBalance: { ...yes.quantity, symbol: "YES" }, noBalance: { ...no.quantity, symbol: "NO" },
    claim: args.claim, observedAtUnix, minContextSlot: BigInt(result.context.slot),
  };
  return {
    wallet: wallet.toBase58(), group: group.toBase58(), market: market.toBase58(), legIndex,
    authority: groupAccount.authority.toBase58(), endUnix: groupAccount.endTs.toString(),
    yesMint: yesMint.toBase58(), noMint: noMint.toBase58(), commitment, snapshot,
    accounts: { yes, no },
    claimBlockers: [
      ...(yes.nonAssociatedAmount.amount > 0n || no.nonAssociatedAmount.amount > 0n ? ["non_associated_holdings"] : []),
      ...(yes.frozenAccounts > 0 || no.frozenAccounts > 0 ? ["frozen_outcome_account"] : []),
    ],
  };
}
