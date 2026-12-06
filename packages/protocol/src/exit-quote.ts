import { supportedOutcomeCount } from "@paritypilot/domain";
import type { GroupMarketAccount, MarketAccount, PmAmmClient } from "@pm-amm/sdk";
import { PublicKey, ComputeBudgetProgram, Transaction, VersionedTransaction } from "@solana/web3.js";
import { AccountLayout, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { APPROVAL_WINDOW_SECONDS, proofQuoteMicro } from "@paritypilot/domain";
import { observeProofBalances } from "./proof-read.js";
import { marketState, quoteSwap, minOutput } from "./pm-amm-helpers.js";
import { quotePairExit } from "./pair-exit.js";
import { assertDevnetSendAllowed, type NetworkConfig } from "./network.js";
export async function readSimulatedExit(client: PmAmmClient, network: NetworkConfig, wallet: PublicKey, market: PublicKey, mint: PublicKey) {
  const { preview } = await prepareOutcomeExit(client, network, wallet, market, mint);
  return preview;
}

export async function prepareOutcomeExit(client: PmAmmClient, network: NetworkConfig, wallet: PublicKey, market: PublicKey, mint: PublicKey, limit?: { quantity: bigint; observedWalletQuantity: bigint; group: PublicKey }, route: "sale" | "redeem" = "sale") {
  const startedAt = Date.now();
  assertDevnetSendAllowed({ ...network, genesisHash: await client.connection.getGenesisHash() });
  if (client.programId.toBase58() !== network.programId || client.collateralMint.toBase58() !== network.collateralMint) throw new Error("SDK identity mismatch");
  const initial = await client.connection.getAccountInfo(market, "confirmed");
  if (!initial || !initial.owner.equals(client.programId)) throw new Error("Invalid market owner");
  const initialMarket = client.program.coder.accounts.decode("market", initial.data) as MarketAccount;
  const yes = client.yesMint(market), no = client.noMint(market);
  if (!mint.equals(yes) && !mint.equals(no)) throw new Error("Mint is not an outcome for this market");
  const [snapshot, recoveryBlockhash] = await Promise.all([
    observeProofBalances(client.connection, network, { wallets: [wallet.toBase58()], mints: [network.collateralMint, yes.toBase58(), no.toBase58()],
      tokenAccounts: [], stateAccounts: [market.toBase58(), initialMarket.group.toBase58()] }, "confirmed"),
    limit ? client.connection.getLatestBlockhashAndContext("confirmed") : undefined,
  ]);
  const marketInfo = snapshot.states[market.toBase58()], groupInfo = snapshot.states[initialMarket.group.toBase58()];
  if (!marketInfo || !groupInfo) throw new Error("Missing group/market state");
  const account = client.program.coder.accounts.decode("market", Buffer.from(marketInfo.data, "base64")) as MarketAccount;
  const group = client.program.coder.accounts.decode("groupMarket", Buffer.from(groupInfo.data, "base64")) as GroupMarketAccount;
  if (limit && !initialMarket.group.equals(limit.group)) throw new Error("Exit group changed");
  if (!account.group.equals(initialMarket.group) || !account.authority.equals(group.authority) || account.endTs.toString() !== group.endTs.toString() || !account.collateralMint.equals(client.collateralMint) || !account.yesMint.equals(yes) || !account.noMint.equals(no) || !supportedOutcomeCount(group.legCount) || new Set(group.legs.slice(0, group.legCount).map(String)).size !== group.legCount || !group.legs.slice(0, group.legCount).some(k => k.equals(market))) throw new Error("Exit market/group identity mismatch");
  const quotedAtUnix = Math.floor(Date.now() / 1000), state = marketState(account, quotedAtUnix);
  if (state.expired || state.resolved || group.resolved) throw new Error("Market no longer accepts exits");
  const balances = snapshot.wallets[wallet.toBase58()]!;
  const walletQuantity = BigInt(balances.tokens[mint.toBase58()] ?? "0");
  const quantity = limit?.quantity ?? walletQuantity;
  if (limit && (walletQuantity !== limit.observedWalletQuantity || quantity > walletQuantity)) throw new Error("Recovery holdings changed");
  if (quantity <= 0n) throw new Error("No outcome tokens to estimate");
  if (BigInt(balances.nonAssociated[mint.toBase58()] ?? "0") > 0n) throw new Error("Non-associated holdings are unsupported for this full-wallet exit");
  if (quantity > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("Outcome quantity exceeds safe helper range");
  const atas = [client.collateralMint, yes, no].map(m => getAssociatedTokenAddressSync(m, wallet));
  if (atas.some(a => !snapshot.accounts[a.toBase58()])) throw new Error("All swap token accounts must already exist");
  const quote = quoteSwap(account, mint.equals(yes) ? "yesToUsdc" : "noToUsdc", Number(quantity), quotedAtUnix);
  // The redeem route swaps part of the holding to the opposite side for free and redeems the pairs at 1.00 each, so
  // what it returns is fixed when it is built: the number of pairs.
  const pair = route === "redeem" ? quotePairExit(account, mint.equals(yes) ? "yes" : "no", Number(quantity), quotedAtUnix) : null;
  if (route === "redeem" && !pair) throw new Error("No pairs can be redeemed from this holding");
  const expected = pair ? String(pair.pairsMicro) : proofQuoteMicro(quote.out), floor = pair ? pair.pairsMicro : minOutput(quote);
  if (!Number.isSafeInteger(floor) || floor <= 0) throw new Error("No positive executable output floor");
  const instructions = pair ? [
    await client.ix.swap({ signer: wallet, market, direction: mint.equals(yes) ? "yesToNo" : "noToYes", amountIn: BigInt(pair.swapInMicro), minOutput: BigInt(pair.pairsMicro), creatorAuthority: account.authority, collateralMint: client.collateralMint }),
    await client.ix.redeemPair({ signer: wallet, market, amount: BigInt(pair.pairsMicro), collateralMint: client.collateralMint }),
  ] : [await client.ix.swap({ signer: wallet, market, direction: mint.equals(yes) ? "yesToUsdc" : "noToUsdc", amountIn: quantity, minOutput: BigInt(floor), creatorAuthority: account.authority, collateralMint: client.collateralMint })];
  const { context: blockhashContext, value: latest } = recoveryBlockhash ??
    { context: { slot: Number(snapshot.slot) }, value: await client.connection.getLatestBlockhash("confirmed") };
  const tx = new Transaction({ feePayer: wallet, recentBlockhash: latest.blockhash }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ...instructions);
  const unsigned = new VersionedTransaction(tx.compileMessage()); // No key material or signing is available in this read-only adapter.
  const simulationConfig = { sigVerify: false, replaceRecentBlockhash: false, commitment: "confirmed" as const,
    minContextSlot: Number(snapshot.slot), accounts: { encoding: "base64" as const, addresses: atas.map(String) } };
  async function readFee() {
    const fee = await client.connection.getFeeForMessage(unsigned.message, "confirmed");
    if (fee.value === null || !Number.isSafeInteger(fee.value) || fee.value < 0 || BigInt(balances.lamports) < BigInt(fee.value)) {
      throw new Error("Insufficient SOL or unavailable network fee for exit simulation");
    }
    return fee.value;
  }
  const readSimulation = () => client.connection.simulateTransaction(unsigned, simulationConfig);
  const [fee, simulated, baseline] = limit ? await Promise.all([
    readFee(), readSimulation(), client.connection.getMultipleAccountsInfoAndContext([market, initialMarket.group, wallet, ...atas], {
      commitment: "confirmed", minContextSlot: Number(snapshot.slot),
    }),
  ]) : [await readFee(), await readSimulation(), undefined] as const;
  if (simulated.value.err || !simulated.value.accounts || simulated.value.accounts.length !== 3 || !Number.isSafeInteger(simulated.context.slot) || simulated.context.slot < Number(snapshot.slot)) throw new Error("Exit simulation failed or account data is unavailable");
  if (simulated.context.slot !== Number(snapshot.slot)) {
    const sameBalance = atas.every((address, index) => {
      const account = baseline?.value[index + 3];
      if (!account?.owner.equals(TOKEN_PROGRAM_ID) || account.data.length !== AccountLayout.span) return false;
      const token = AccountLayout.decode(account.data);
      return token.owner.equals(wallet) && token.mint.equals([client.collateralMint, yes, no][index]!) &&
        token.state === 1 && token.amount.toString() === snapshot.accounts[address.toBase58()]?.amount;
    });
    if (baseline?.context.slot !== simulated.context.slot || !sameBalance ||
        !baseline.value[0]?.owner.equals(client.programId) || baseline.value[0]?.data.toString("base64") !== marketInfo.data ||
        !baseline.value[1]?.owner.equals(client.programId) || baseline.value[1]?.data.toString("base64") !== groupInfo.data ||
        String(baseline.value[2]?.lamports) !== balances.lamports) {
      throw new Error("Exit simulation and balances do not share a bank; retry for a fresh estimate");
    }
  }
  const values = simulated.value.accounts.map((info, index) => {
    if (!info || info.owner !== TOKEN_PROGRAM_ID.toBase58() || !Array.isArray(info.data) || info.data[1] !== "base64") throw new Error("Invalid simulated token account");
    const data = Buffer.from(info.data[0], "base64"); if (data.length !== AccountLayout.span) throw new Error("Invalid simulated account layout");
    const token = AccountLayout.decode(data), expectedMint = [client.collateralMint, yes, no][index]!;
    if (!token.owner.equals(wallet) || !token.mint.equals(expectedMint) || token.state !== 1) throw new Error("Simulated token identity mismatch");
    return token.amount.toString();
  });
  const inputIndex = mint.equals(yes) ? 1 : 2, otherIndex = inputIndex === 1 ? 2 : 1;
  const beforeCollateral = snapshot.accounts[atas[0]!.toBase58()]!.amount;
  const beforeOther = snapshot.accounts[atas[otherIndex]!.toBase58()]!.amount;
  if (limit && (BigInt(values[inputIndex]!) !== walletQuantity - quantity ||
      BigInt(values[0]!) - BigInt(beforeCollateral) < BigInt(floor) ||
      // The redeem route may leave a few opposite tokens the swap returned beyond the pairs redeemed; a sale leaves none.
      (pair ? BigInt(values[otherIndex]!) < BigInt(beforeOther) || BigInt(values[0]!) - BigInt(beforeCollateral) !== BigInt(floor) : values[otherIndex] !== beforeOther))) {
    throw new Error("Recovery simulation disagreed with the committed quantities");
  }
  const expiresAtMs = startedAt + APPROVAL_WINDOW_SECONDS * 1_000;
  if (limit && Date.now() >= expiresAtMs) throw new Error("Recovery quote expired");
  return { transaction: unsigned, expiresAtMs, blockhashContextSlot: blockhashContext.slot, lastValidBlockHeight: latest.lastValidBlockHeight, creatorAuthority: account.authority.toBase58(), preview: {
    route, saleOutputMicro: String(quote.out),
    mint: mint.toBase58(), quantityMicro: quantity.toString(), quotedOutputMicro: expected, minimumOutputMicro: String(floor),
    beforeCollateralMicro: beforeCollateral, afterCollateralMicro: values[0]!, afterInputMicro: values[inputIndex]!, beforeOtherMicro: beforeOther, afterOtherMicro: values[otherIndex]!,
    sourceSlot: snapshot.slot, simulationSlot: String(simulated.context.slot), quotedAtUnix, networkFeeLamports: String(fee), unitsConsumed: simulated.value.unitsConsumed ?? null,
  } };
}
