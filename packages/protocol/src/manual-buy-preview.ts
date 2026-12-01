import type { GroupMarketAccount, MarketAccount, PmAmmClient } from "@pm-amm/sdk";
import { AccountLayout, MintLayout, TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { ComputeBudgetProgram, PACKET_DATA_SIZE, PublicKey, SYSVAR_CLOCK_PUBKEY, SystemProgram, Transaction, VersionedTransaction, type AccountInfo } from "@solana/web3.js";
import { QUOTE_MAX_AGE_SECONDS, REGULAR_CUTOFF_SECONDS, classifyGroup, evaluateBasket, proofQuoteGapPpb, type SourceClassification } from "@paritypilot/domain";
import { mapGroupAccount } from "./group-map.js";
import { tryQuoteUsdcToNo } from "./leg-quote.js";
import { assertDevnetSendAllowed, type NetworkConfig } from "./network.js";

export class ManualBuyPreviewBlocked extends Error {}

type PreviewInput = {
  client: PmAmmClient;
  network: NetworkConfig;
  wallet: PublicKey;
  groupAddress: PublicKey;
  markets: [PublicKey, PublicKey, PublicKey];
  fingerprint: string;
  source: SourceClassification;
  budgetMicro: bigint;
  reconciledFirstLeg?: { spent: bigint; acquired: bigint; walletNo: bigint };
  reconciledSecondLeg?: { spent: bigint; acquired: bigint; walletNo: bigint };
};

const SYSVAR_OWNER = new PublicKey("Sysvar1111111111111111111111111111111111111");

function accountData(info: AccountInfo<Buffer> | null | undefined, owner: PublicKey, message: string) {
  if (!info?.owner.equals(owner) || info.executable) throw new ManualBuyPreviewBlocked(message);
  return info.data;
}

function tokenAmount(data: Buffer, wallet: PublicKey, mint: PublicKey): bigint {
  if (data.length !== AccountLayout.span) throw new ManualBuyPreviewBlocked("Invalid token account layout.");
  const token = AccountLayout.decode(data);
  if (!token.owner.equals(wallet) || !token.mint.equals(mint) || token.state !== 1) throw new ManualBuyPreviewBlocked("Token account identity or state is invalid.");
  return token.amount;
}

function chainClock(data: Buffer, slot: number): number {
  // Solana Clock: slot at offset 0, Unix timestamp at offset 32.
  if (data.length !== 40 || data.readBigUInt64LE(0) !== BigInt(slot)) throw new ManualBuyPreviewBlocked("Chain clock did not match the account snapshot.");
  const nowUnix = Number(data.readBigInt64LE(32));
  if (!Number.isSafeInteger(nowUnix) || nowUnix <= 0) throw new ManualBuyPreviewBlocked("Chain clock is unavailable.");
  return nowUnix;
}

function checkedLamports(value: number): bigint {
  if (!Number.isSafeInteger(value) || value < 0) throw new ManualBuyPreviewBlocked("SOL balance or fee is outside the supported range.");
  return BigInt(value);
}

/** Build and simulate one unsigned NO purchase. The caller owns rules review and basket authorization. */
export async function previewManualBuy(input: PreviewInput) {
  return (await prepareManualBuy(input)).preview;
}

/** The exact simulated bytes are for an internal wallet-signing boundary. */
export async function prepareManualBuy(input: PreviewInput) {
  const { client, network, wallet, markets } = input;
  assertDevnetSendAllowed({ ...network, genesisHash: await client.connection.getGenesisHash() });
  if (!client.programId.equals(new PublicKey(network.programId)) || !client.collateralMint.equals(new PublicKey(network.collateralMint)) || !PublicKey.isOnCurve(wallet.toBytes())) {
    throw new ManualBuyPreviewBlocked("Devnet client or wallet identity mismatch.");
  }

  // A changed account or unaligned simulation bank requires a completely new quote.
  for (let attempt = 0; attempt < 3; attempt++) {
    const preview = await previewAtCurrentBank(input, markets[input.reconciledSecondLeg ? 2 : input.reconciledFirstLeg ? 1 : 0]);
    if (preview) return preview;
  }
  throw new ManualBuyPreviewBlocked("Devnet moved before simulation could use the quote snapshot. Verify and preview again.");
}

async function previewAtCurrentBank(input: PreviewInput, market: PublicKey) {
  const { client, wallet, groupAddress, markets, budgetMicro, reconciledFirstLeg, reconciledSecondLeg } = input;
  const legIndex: 0 | 1 | 2 = reconciledSecondLeg ? 2 : reconciledFirstLeg ? 1 : 0;
  const priorLegs = [reconciledFirstLeg, reconciledSecondLeg];
  const alreadySpent = priorLegs.reduce((sum, leg) => sum + (leg?.spent ?? 0n), 0n);
  const { connection } = client;
  const mints = [client.collateralMint, client.yesMint(market), client.noMint(market)] as const;
  const atas = mints.map(mint => getAssociatedTokenAddressSync(mint, wallet));
  const recent = await connection.getLatestBlockhashAndContext("confirmed");
  const readStartedAtMs = Date.now();
  const priorMints = markets.slice(0, legIndex).map(key => client.noMint(key));
  const keys = [groupAddress, ...markets, SYSVAR_CLOCK_PUBKEY, wallet, ...mints, ...atas];
  keys.push(...priorMints.map(mint => getAssociatedTokenAddressSync(mint, wallet)));
  const { context, value } = await connection.getMultipleAccountsInfoAndContext(keys, {
    commitment: "confirmed", minContextSlot: recent.context.slot,
  });
  const [groupInfo, first, second, third, clockInfo, walletInfo, ...tokenInfos] = value;
  for (const [index, info] of tokenInfos.splice(mints.length + atas.length).entries()) {
    const mint = priorMints[index]!, prior = priorLegs[index];
    const account = accountData(info, TOKEN_PROGRAM_ID, "A reconciled outcome token account is unavailable.");
    if (!prior || tokenAmount(account, wallet, mint) !== prior.walletNo || prior.walletNo < prior.acquired) {
      throw new ManualBuyPreviewBlocked("A previous wallet holding changed since reconciliation.");
    }
  }
  const slot = context.slot;
  if (!Number.isSafeInteger(slot) || slot < recent.context.slot) throw new ManualBuyPreviewBlocked("Devnet did not return a current bank.");
  const nowUnix = chainClock(accountData(clockInfo, SYSVAR_OWNER, "Chain clock is unavailable."), slot);
  const group = client.program.coder.accounts.decode("groupMarket", accountData(groupInfo, client.programId, "Invalid PREDICT group account.")) as GroupMarketAccount;
  const accounts = [first, second, third].map((info, index) => {
    const data = accountData(info, client.programId, "Invalid PREDICT market account.");
    const account = client.program.coder.accounts.decode("market", data) as MarketAccount;
    const key = markets[index]!;
    if (!group.legs[index]?.equals(key) || !account.authority.equals(group.authority) ||
      !account.yesMint.equals(client.yesMint(key)) || !account.noMint.equals(client.noMint(key)) ||
      !account.vault.equals(client.marketVault(key)) || account.startTs.toNumber() > nowUnix) {
      throw new ManualBuyPreviewBlocked("Live market identities or trading window differ from the basket.");
    }
    return account;
  });
  const observed = mapGroupAccount({ programId: input.network.programId, groupAddress: groupAddress.toBase58(), group, markets: accounts, slot: String(slot), observedAtUnix: nowUnix });
  const decision = classifyGroup(observed, {
    programId: input.network.programId, collateralMint: input.network.collateralMint, nowUnix, source: input.source,
    approval: "approved", approvedFingerprint: input.fingerprint, quoteValidated: false, chainHalted: false,
  });
  if (!decision.integrityOk || group.startTs.toNumber() > nowUnix || observed.startUnix >= observed.endUnix || group.legCount !== markets.length) {
    throw new ManualBuyPreviewBlocked("Live group failed the basket identity, lifecycle or cutoff checks.");
  }

  const basket = evaluateBasket((leg, amount) => {
    const quote = tryQuoteUsdcToNo(accounts[leg]!, amount, nowUnix);
    if (!quote) return { ok: false, reason: "unquotable" };
    return { ok: true, quote: { input: amount, expectedOutput: quote.expectedOutputMicro, minimumOutput: quote.minimumOutputMicro, fee: quote.feeMicro } };
  }, { budgetMicro, quotedAtUnix: nowUnix, nowUnix, solFeeLamports: 0n, reconciledFirstLeg, reconciledSecondLeg });
  if (!basket.ok) throw new ManualBuyPreviewBlocked(`No positive protected basket quote is available (${basket.reason}).`);

  accountData(walletInfo, SystemProgram.programId, "Wallet needs a funded devnet SOL account.");
  const availableLamports = checkedLamports(walletInfo!.lamports);
  for (const info of tokenInfos.slice(0, mints.length)) {
    const data = accountData(info, TOKEN_PROGRAM_ID, "A required mint is missing or invalid.");
    if (data.length !== MintLayout.span) throw new ManualBuyPreviewBlocked("Invalid mint layout.");
    const mint = MintLayout.decode(data);
    if (mint.decimals !== 6 || !mint.isInitialized) throw new ManualBuyPreviewBlocked("Expected initialized six-decimal PREDICT mints.");
  }
  if (tokenInfos.length !== mints.length * 2 || !tokenInfos[mints.length]) throw new ManualBuyPreviewBlocked("Wallet needs a funded devnet mUSDC associated token account.");
  const before = mints.map((mint, i) => {
    const info = tokenInfos[mints.length + i];
    if (!info) return null;
    return {
      amount: tokenAmount(accountData(info, TOKEN_PROGRAM_ID, "Invalid wallet token account."), wallet, mint),
      lamports: checkedLamports(info.lamports),
    };
  });
  if (before[0]!.amount < basket.totalSpendMicro - alreadySpent) throw new ManualBuyPreviewBlocked("Wallet has insufficient mUSDC for the quoted basket.");

  const leg = basket.legs[legIndex];
  const swap = await client.ix.swap({
    signer: wallet, market, direction: "usdcToNo", amountIn: leg.input, minOutput: leg.minimumOutput,
    creatorAuthority: accounts[legIndex]!.authority, collateralMint: client.collateralMint,
  });
  const creates = atas.flatMap((ata, i) => before[i] ? [] : [createAssociatedTokenAccountIdempotentInstruction(wallet, ata, wallet, mints[i]!)]);
  const tx = new Transaction({ feePayer: wallet, recentBlockhash: recent.value.blockhash })
    .add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ...creates, swap);
  const message = tx.compileMessage();
  if (message.header.numRequiredSignatures !== 1 || !message.accountKeys[0]?.equals(wallet)) throw new ManualBuyPreviewBlocked("Expected one explicit wallet signer.");
  const unsigned = new VersionedTransaction(message);
  const packetBytes = unsigned.serialize().length;
  if (packetBytes > PACKET_DATA_SIZE) throw new ManualBuyPreviewBlocked("Unsigned transaction exceeds the Solana packet limit.");

  const cutoff = observed.endUnix - (decision.lane === "regular" ? REGULAR_CUTOFF_SECONDS : 0);
  const expiresAtMs = readStartedAtMs + Math.min(QUOTE_MAX_AGE_SECONDS, cutoff - nowUnix) * 1_000;
  if (Date.now() >= expiresAtMs) return null;
  const [fee, simulation, baseline] = await Promise.all([
    connection.getFeeForMessage(message, "confirmed"),
    connection.simulateTransaction(unsigned, {
      commitment: "confirmed", minContextSlot: slot, sigVerify: false, replaceRecentBlockhash: false,
      accounts: { encoding: "base64", addresses: [...atas, wallet].map(String) },
    }),
    connection.getMultipleAccountsInfoAndContext(keys, { commitment: "confirmed", minContextSlot: slot }),
  ]);
  const simulationSlot = simulation.context.slot;
  const beforeSimulation = simulationSlot === slot ? value : baseline.value;
  // If the RPC has advanced, require an independent snapshot in the exact
  // simulation bank with identical quoted accounts. Exclude only the Clock.
  if (!Number.isSafeInteger(simulationSlot) || simulationSlot < slot ||
    (simulationSlot !== slot && baseline.context.slot !== simulationSlot) ||
    beforeSimulation.length !== value.length || value.some((info, i) => {
      if (keys[i]?.equals(SYSVAR_CLOCK_PUBKEY)) return false;
      const other = beforeSimulation[i];
      if (!info || !other) return info !== other;
      return !info.owner.equals(other.owner) || info.executable !== other.executable ||
        info.lamports !== other.lamports || !info.data.equals(other.data);
    })) return null;
  const clockIndex = keys.findIndex(key => key.equals(SYSVAR_CLOCK_PUBKEY));
  const simulationUnix = chainClock(accountData(beforeSimulation[clockIndex], SYSVAR_OWNER, "Simulation clock is unavailable."), simulationSlot);
  if (simulationUnix < nowUnix || simulationUnix - nowUnix >= QUOTE_MAX_AGE_SECONDS || simulationUnix >= cutoff || Date.now() >= expiresAtMs) return null;
  if (fee.value === null || fee.context.slot < slot) throw new ManualBuyPreviewBlocked("Network fee could not be verified against the quote snapshot.");
  const networkFee = checkedLamports(fee.value);
  if (availableLamports < networkFee) throw new ManualBuyPreviewBlocked("Wallet has insufficient SOL for the simulated transaction fee.");
  const returned = simulation.value.accounts;
  if (simulation.value.err || !returned || returned.length !== atas.length + 1) {
    throw new ManualBuyPreviewBlocked("The protected first-leg transaction failed devnet simulation or returned incomplete accounts.");
  }

  let accountRent = 0n;
  const after = mints.map((mint, i) => {
    const post = returned[i];
    if (!post || post.owner !== TOKEN_PROGRAM_ID.toBase58() || post.executable || !Array.isArray(post.data) || post.data[1] !== "base64") {
      throw new ManualBuyPreviewBlocked("Simulation returned an invalid token account.");
    }
    const lamports = checkedLamports(post.lamports);
    const pre = before[i];
    if (pre ? lamports !== pre.lamports : lamports <= 0n) throw new ManualBuyPreviewBlocked("Simulation returned unexpected token-account rent.");
    if (!pre) accountRent += lamports;
    return tokenAmount(Buffer.from(post.data[0], "base64"), wallet, mint);
  });
  const payer = returned[atas.length];
  if (!payer || payer.owner !== SystemProgram.programId.toBase58() || payer.executable ||
    availableLamports - checkedLamports(payer.lamports) !== networkFee + accountRent) {
    throw new ManualBuyPreviewBlocked("Simulated SOL debit differs from the network fee and account rent.");
  }
  const simulatedSpend = before[0]!.amount - after[0]!;
  const simulatedOutput = after[2]! - (before[2]?.amount ?? 0n);
  if (simulatedSpend !== leg.input || simulatedOutput < leg.minimumOutput || after[1] !== (before[1]?.amount ?? 0n)) {
    throw new ManualBuyPreviewBlocked("Simulated balances did not satisfy the committed input, output floor or unchanged YES balance.");
  }
  const preview = {
    simulationOnly: true as const, quoteAcceptanceThreshold: null,
    wallet: wallet.toBase58(), groupAddress: groupAddress.toBase58(), marketAddress: market.toBase58(), outputMint: mints[2].toBase58(),
    creatorAuthority: accounts[legIndex]!.authority.toBase58(),
    legIndex, remainingBudgetMicro: (budgetMicro - alreadySpent).toString(),
    decimals: 6, quoteSlot: String(slot), simulationSlot: String(simulationSlot), quotedAtChainUnix: nowUnix, simulatedAtChainUnix: simulationUnix, cutoffUnix: cutoff, expiresAtMs,
    budgetMicro: budgetMicro.toString(), totalQuotedBasketSpendMicro: basket.totalSpendMicro.toString(),
    protectedSurplusMicro: basket.protectedSurplusMicro.toString(), optimisticSurplusMicro: basket.optimisticSurplusMicro.toString(),
    inputMicro: leg.input.toString(), expectedOutputMicro: leg.expectedOutput.toString(), minimumOutputMicro: leg.minimumOutput.toString(),
    quotedSwapFeeMicro: leg.fee.toString(), simulatedSpendMicro: simulatedSpend.toString(), simulatedOutputMicro: simulatedOutput.toString(),
    observedQuoteGapPpb: proofQuoteGapPpb(leg.expectedOutput.toString(), simulatedOutput.toString()),
    networkFeeLamports: networkFee.toString(), accountRentLamports: accountRent.toString(),
    simulatedAccountCreations: atas.filter((_, i) => !before[i]).map(String),
    packetBytes, unitsConsumed: simulation.value.unitsConsumed ?? null,
  };
  return { preview, transaction: unsigned, blockhashContextSlot: recent.context.slot, lastValidBlockHeight: recent.value.lastValidBlockHeight };
}

export type ManualLegPreview = Awaited<ReturnType<typeof prepareManualBuy>>["preview"];
