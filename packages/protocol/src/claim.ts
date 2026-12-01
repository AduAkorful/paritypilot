import type { PmAmmClient } from "@pm-amm/sdk";
import { AccountLayout, getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { ComputeBudgetProgram, PACKET_DATA_SIZE, PublicKey, SystemProgram, Transaction, VersionedTransaction } from "@solana/web3.js";
import { classifySettlement, SETTLEMENT_MAX_AGE_SECONDS, type WalletReceipt } from "@paritypilot/domain";
import type { NetworkConfig } from "./network.js";
import { observeProofBalances } from "./proof-read.js";
import { readSettlementMonitoringSnapshot } from "./settlement-read.js";

export type ClaimContext = {
  client: PmAmmClient; network: NetworkConfig; wallet: PublicKey; group: PublicKey; market: PublicKey; legIndex: 0 | 1 | 2;
};
type ClaimTerms = NonNullable<WalletReceipt["claim"]>;
export class ClaimBlocked extends Error {}

export async function readClaimTerms(input: ClaimContext) {
  const state = await readSettlementMonitoringSnapshot(input);
  const view = classifySettlement(state.snapshot, Math.floor(Date.now() / 1000), SETTLEMENT_MAX_AGE_SECONDS);
  const winningSide = state.snapshot.leg?.winningSide;
  if (state.claimBlockers.length || view.status !== "claim_candidate" || !view.estimatedClaim || !winningSide ||
      !state.snapshot.yesBalance || !state.snapshot.noBalance) {
    throw new ClaimBlocked(`Claim unavailable (${state.claimBlockers.join(", ") || view.status}).`);
  }
  const terms: ClaimTerms = {
    yesMint: state.yesMint, noMint: state.noMint, winningSide, yesBurnMicro: state.snapshot.yesBalance.amount.toString(),
    noBurnMicro: state.snapshot.noBalance.amount.toString(), collateralMicro: view.estimatedClaim.amount.toString(),
  };
  return { terms, slot: Number(state.snapshot.minContextSlot), resolution: state.snapshot.group! };
}

export async function prepareClaim(input: ClaimContext) {
  const { client, network, wallet, market } = input;
  const { connection } = client;
  const start = Date.now();
  const { terms, slot, resolution } = await readClaimTerms(input);
  const mints = [client.collateralMint, new PublicKey(terms.yesMint), new PublicKey(terms.noMint)];
  const accounts = mints.map(mint => getAssociatedTokenAddressSync(mint, wallet));
  const before = await observeProofBalances(connection, network, {
    wallets: [wallet.toBase58()], mints: mints.map(String), requiredMints: mints.map(String), tokenAccounts: [], stateAccounts: [],
  }, "confirmed", slot);
  const watched = accounts.map(ata => before.accounts[ata.toBase58()]);
  const walletState = before.wallets[wallet.toBase58()]!;
  if (watched.some(account => !account) || watched[1]?.amount !== terms.yesBurnMicro || watched[2]?.amount !== terms.noBurnMicro ||
      walletState.tokens[terms.yesMint] !== terms.yesBurnMicro || walletState.tokens[terms.noMint] !== terms.noBurnMicro) {
    throw new ClaimBlocked("Claim requires both outcome ATAs and stable full-wallet balances.");
  }
  const { context: blockhashContext, value: latest } = await connection.getLatestBlockhashAndContext({ commitment: "confirmed", minContextSlot: Number(before.slot) });
  const ix = await client.ix.claimWinnings({ signer: wallet, market, collateralMint: client.collateralMint });
  const message = new Transaction({ feePayer: wallet, recentBlockhash: latest.blockhash })
    .add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ix).compileMessage();
  if (message.header.numRequiredSignatures !== 1 || !message.accountKeys[0]?.equals(wallet)) throw new ClaimBlocked("Invalid claim signer.");
  const transaction = new VersionedTransaction(message);
  if (transaction.serialize().length > PACKET_DATA_SIZE) throw new ClaimBlocked("Claim exceeds the legacy packet limit.");
  const [fee, simulation] = await Promise.all([
    connection.getFeeForMessage(message, "confirmed"),
    connection.simulateTransaction(transaction, {
      sigVerify: false, replaceRecentBlockhash: false, commitment: "confirmed", minContextSlot: Number(before.slot),
      accounts: { encoding: "base64", addresses: accounts.map(String) },
    }),
  ]);
  if (fee.value === null || !Number.isSafeInteger(fee.value) || fee.value < 0 || BigInt(walletState.lamports) < BigInt(fee.value) ||
      simulation.value.err || !simulation.value.accounts || simulation.value.accounts.length !== accounts.length ||
      !Number.isSafeInteger(simulation.context.slot) || simulation.context.slot < Number(before.slot)) {
    throw new ClaimBlocked("Claim simulation or network fee could not be verified.");
  }
  const after = simulation.value.accounts.map((row, i) => {
    // PREDICT closes the burned outcome ATAs. The mUSDC account must stay open.
    if (i > 0 && (!row || (row.lamports === 0 && row.owner === SystemProgram.programId.toBase58() &&
        Array.isArray(row.data) && row.data[0] === "" && row.data[1] === "base64"))) return 0n;
    if (!row || row.owner !== TOKEN_PROGRAM_ID.toBase58() || !Array.isArray(row.data) || row.data[1] !== "base64") throw new ClaimBlocked("Missing simulated claim token account.");
    const bytes = Buffer.from(row.data[0], "base64");
    if (bytes.length !== AccountLayout.span) throw new ClaimBlocked("Invalid simulated claim token layout.");
    const token = AccountLayout.decode(bytes);
    if (token.state !== 1 || !token.owner.equals(wallet) || !token.mint.equals(mints[i]!)) throw new ClaimBlocked("Invalid simulated claim token identity.");
    return token.amount;
  });
  if (after[0]! - BigInt(watched[0]!.amount) !== BigInt(terms.collateralMicro) || after[1] !== 0n || after[2] !== 0n) {
    throw new ClaimBlocked("Simulation did not burn both balances and credit the expected collateral.");
  }
  const expiresAtMs = start + SETTLEMENT_MAX_AGE_SECONDS * 1_000;
  if (Date.now() >= expiresAtMs) throw new ClaimBlocked("Claim preview expired.");
  return {
    transaction, blockhashContextSlot: blockhashContext.slot, lastValidBlockHeight: latest.lastValidBlockHeight,
    preview: {
      ...terms, resolution, wallet: wallet.toBase58(), group: input.group.toBase58(), market: market.toBase58(), legIndex: input.legIndex,
      decimals: 6 as const, expiresAtMs, simulationSlot: simulation.context.slot, networkFeeLamports: String(fee.value),
    },
  };
}

export type ClaimPreview = Awaited<ReturnType<typeof prepareClaim>>["preview"];
