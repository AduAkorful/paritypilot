import { supportedOutcomeCount } from "@paritypilot/domain";
import type { GroupMarketAccount, MarketAccount, PmAmmClient } from "@pm-amm/sdk";
import { AccountLayout, MintLayout, TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { ComputeBudgetProgram, PACKET_DATA_SIZE, PublicKey, SYSVAR_CLOCK_PUBKEY, SystemProgram, Transaction, VersionedTransaction, type AccountInfo } from "@solana/web3.js";
import { APPROVAL_WINDOW_SECONDS, QUOTE_MAX_AGE_SECONDS, REGULAR_CUTOFF_SECONDS, classifyGroup, compareBasketSizes, evaluateBasket, evaluateCompletion, outcomeRouteLegs, outcomeRouteOf, proofQuoteGapPpb, sizeOutcomeRoute, type LegQuoter, type OutcomeRouteQuote, type SourceClassification, type Strategy } from "@paritypilot/domain";
import { mapGroupAccount } from "./group-map.js";
import { minOutput, quoteSwap } from "./pm-amm-helpers.js";
import { tryQuoteOutcomeBuy } from "./leg-quote.js";
import { assertDevnetSendAllowed, type NetworkConfig } from "./network.js";

export class ManualBuyPreviewBlocked extends Error {}
/** The RPC answered with accounts from two different banks. The same read usually succeeds a moment later. */
class SnapshotMismatch extends ManualBuyPreviewBlocked {}

export type AtomicApproval = {
  transaction: VersionedTransaction;
  legs: readonly { inputMicro: string; minimumOutputMicro: string }[];
  networkFeeLamports: string;
  accountRentLamports: string;
};

type PreviewInput = {
  client: PmAmmClient;
  network: NetworkConfig;
  wallet: PublicKey;
  groupAddress: PublicKey;
  /** One market per outcome, in the group's order. */
  markets: PublicKey[];
  fingerprint: string;
  source: SourceClassification;
  budgetMicro: bigint;
  strategy?: Strategy;
  /** Outcomes of this basket already bought and confirmed, in order from the first. */
  reconciledLegs?: readonly { spent: bigint; acquired: bigint; walletNo: bigint }[];
  /** The user saw and accepted that finishing this partly filled basket locks in a loss. */
  acceptLockedLoss?: boolean;
  /**
   * Backing one outcome instead of buying the basket: YES on the target, or NO on every other outcome, as
   * `strategy` says. `held` are this position's legs already bought. `minWinPayoutMicro` is what the holder
   * was shown when they chose the route; terms more than a slippage step worse than it are refused.
   */
  outcome?: { target: number; held: readonly PriorLeg[]; minWinPayoutMicro: bigint | null };
};
type PriorLeg = { leg: number; spent: bigint; acquired: bigint; walletNo: bigint };

/** Which leg this preview buys, and the legs of the same position bought before it. */
function plannedLeg(input: PreviewInput): { legIndex: number; prior: PriorLeg[]; rest: number[] } {
  if (!input.outcome) {
    const prior: PriorLeg[] = (input.reconciledLegs ?? []).map((held, leg) => ({ leg, ...held }));
    if (prior.length >= input.markets.length) throw new ManualBuyPreviewBlocked("Every buy of this basket is already complete.");
    return { legIndex: prior.length, prior, rest: input.markets.map((_, leg) => leg).slice(prior.length + 1) };
  }
  const order = outcomeRouteLegs(outcomeRouteOf(input.strategy ?? "no"), input.outcome.target, input.markets.length);
  const [next, ...rest] = order.filter(leg => !input.outcome!.held.some(held => held.leg === leg));
  if (next === undefined) throw new ManualBuyPreviewBlocked("Every buy of this position is already complete.");
  return { legIndex: next, prior: [...input.outcome.held], rest };
}

// A fresh quote may be this much worse than the terms the holder chose before the buy is refused.
const OUTCOME_TOLERANCE_BPS = 100n;

function evaluateOutcome(accounts: MarketAccount[], input: PreviewInput, nowUnix: number) {
  const outcome = input.outcome!, strategy = input.strategy ?? "no";
  const result = sizeOutcomeRoute((side, leg, amount) => {
    const quote = tryQuoteOutcomeBuy(accounts[leg]!, amount, nowUnix, side);
    return quote ? { ok: true, quote: { input: amount, expectedOutput: quote.expectedOutputMicro, minimumOutput: quote.minimumOutputMicro, fee: quote.feeMicro } } : { ok: false, reason: "unquotable" };
  }, accounts.length, outcome.target, outcomeRouteOf(strategy), { capitalMicro: input.budgetMicro }, outcome.held.map(({ leg, spent, acquired }) => ({ leg, spent, acquired })));
  if (!result.ok) throw new ManualBuyPreviewBlocked(result.reason === "too_small" ? "The amount left is too small to buy the next outcome." : "This market cannot be quoted right now.");
  const quote: OutcomeRouteQuote = result.quote;
  if (outcome.minWinPayoutMicro !== null && quote.winPayoutMicro * 10_000n < outcome.minWinPayoutMicro * (10_000n - OUTCOME_TOLERANCE_BPS)) {
    throw new ManualBuyPreviewBlocked("The price moved since you chose this route. Go back to the market to see current terms.");
  }
  const legs: Array<{ input: bigint; expectedOutput: bigint; minimumOutput: bigint; fee: bigint } | undefined> = accounts.map(() => undefined);
  for (const leg of quote.legs) legs[leg.leg] = leg;
  return {
    legs, totalSpendMicro: quote.spendMicro, protectedPayoutMicro: quote.otherwisePayoutMicro,
    // For one outcome there is no result-independent profit: these are the profit if the outcome wins.
    protectedSurplusMicro: quote.winProfitMicro, optimisticSurplusMicro: quote.expectedWinProfitMicro, outcome: quote,
    lockedLossMicro: 0n, worstIfStoppedMicro: null as bigint | null,
  };
}

/** Finishing would lock in a loss that is still smaller than the worst case of stopping. */
export class CompletionAtLoss extends ManualBuyPreviewBlocked {
  constructor(readonly lockedLossMicro: bigint, readonly worstIfStoppedMicro: bigint) {
    super("Finishing this basket now locks in a loss, which is smaller than the worst case of stopping. Accept the loss to continue.");
  }
}

function evaluatePurchase(accounts: MarketAccount[], input: PreviewInput, nowUnix: number) {
  const strategy = input.strategy ?? "no";
  const quoter: LegQuoter = (leg, amount) => {
    const quote = tryQuoteOutcomeBuy(accounts[leg]!, amount, nowUnix, strategy);
    return quote ? { ok: true, quote: { input: amount, expectedOutput: quote.expectedOutputMicro, minimumOutput: quote.minimumOutputMicro, fee: quote.feeMicro } } : { ok: false, reason: "unquotable" };
  };
  const { budgetMicro } = input, reconciledLegs = input.reconciledLegs ?? [], legCount = accounts.length;
  if (strategy === "no") {
    const request = { legCount, budgetMicro, nowUnix, quotedAtUnix: nowUnix, solFeeLamports: 0n, reconciledLegs };
    const result = evaluateBasket(quoter, request);
    if (result.ok) return { ...result, lockedLossMicro: 0n, worstIfStoppedMicro: null };
    // A partly filled basket may be worth finishing at a small loss to remove directional exposure.
    const completion = reconciledLegs.length > 0 ? evaluateCompletion(quoter, request) : null;
    if (completion?.ok) {
      if (completion.lockedLossMicro > 0n && input.acceptLockedLoss !== true) throw new CompletionAtLoss(completion.lockedLossMicro, completion.worstIfStoppedMicro);
      return completion;
    }
    throw new ManualBuyPreviewBlocked(`No positive protected basket quote is available (${result.reason}).`);
  }

  const committed = reconciledLegs.map(leg => ({ input: leg.spent, expectedOutput: leg.acquired, minimumOutput: leg.acquired, fee: 0n }));
  const [result] = compareBasketSizes(() => quoter, legCount, [budgetMicro], strategy, nowUnix, nowUnix, committed);
  if (!result?.allocations || BigInt(result.protectedSurplusMicro ?? "0") <= 0n) {
    throw new ManualBuyPreviewBlocked("No positive protected YES basket was found. Review the held legs before continuing.");
  }
  return {
    legs: result.allocations.map(leg => ({ input: BigInt(leg.inputMicro), expectedOutput: BigInt(leg.expectedOutputMicro), minimumOutput: BigInt(leg.minimumOutputMicro), fee: BigInt(leg.feeMicro) })),
    totalSpendMicro: BigInt(result.inputMicro!),
    protectedPayoutMicro: BigInt(result.protectedPayoutMicro!),
    protectedSurplusMicro: BigInt(result.protectedSurplusMicro!),
    optimisticSurplusMicro: BigInt(result.optimisticSurplusMicro!),
  };
}

/** The single-transaction basket was measured with three swaps; more do not fit Solana's limits. */
const ATOMIC_LEGS = 3;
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
  if (data.length !== 40 || data.readBigUInt64LE(0) !== BigInt(slot)) throw new SnapshotMismatch("Chain clock did not match the account snapshot.");
  const nowUnix = Number(data.readBigInt64LE(32));
  if (!Number.isSafeInteger(nowUnix) || nowUnix <= 0) throw new ManualBuyPreviewBlocked("Chain clock is unavailable.");
  return nowUnix;
}

function checkedLamports(value: number): bigint {
  if (!Number.isSafeInteger(value) || value < 0) throw new ManualBuyPreviewBlocked("SOL balance or fee is outside the supported range.");
  return BigInt(value);
}

/** Build and simulate one unsigned outcome purchase. The caller owns rules review and basket authorization. */
export async function previewManualBuy(input: PreviewInput) {
  return (await prepareManualBuy(input)).preview;
}

/** The exact simulated bytes are for an internal wallet-signing boundary. */
export async function prepareManualBuy(input: PreviewInput) {
  return (await prepareBuys(input, 1))[0]!;
}

/** The most buys one wallet approval may cover. Signed transactions expire about a minute after they are prepared. */
export const BATCH_MAX_BUYS = 4;
// A buy signed in a batch may be sent this long after the batch was prepared, if its blockhash is still valid.
const BATCH_SEND_WINDOW_SECONDS = 90;

/**
 * Prepare the next `count` buys of a basket from one read of the chain, for a wallet that signs them in one
 * prompt. Every buy is sized by the same quote, carries its own minimum and is simulated on its own. Later
 * buys are not re-sized from the earlier fills: a fill above its minimum only improves the basket.
 */
export async function prepareManualBuyBatch(input: PreviewInput, count: number) {
  if (!Number.isSafeInteger(count) || count < 1 || count > BATCH_MAX_BUYS) throw new ManualBuyPreviewBlocked("Unsupported number of buys for one approval.");
  return prepareBuys(input, count);
}

async function prepareBuys(input: PreviewInput, count: number) {
  const { client, network, wallet } = input;
  assertDevnetSendAllowed({ ...network, genesisHash: await client.connection.getGenesisHash() });
  if (!client.programId.equals(new PublicKey(network.programId)) || !client.collateralMint.equals(new PublicKey(network.collateralMint)) || !PublicKey.isOnCurve(wallet.toBytes())) {
    throw new ManualBuyPreviewBlocked("Devnet client or wallet identity mismatch.");
  }

  // A changed account or unaligned simulation bank requires a completely new quote. Several simulations
  // have to line up for a batch, so it gets more tries.
  for (let attempt = 0; attempt < (count > 1 ? 5 : 3); attempt++) {
    try {
      const previews = await previewAtCurrentBank(input, count);
      if (previews) return previews;
    } catch (error) {
      // Nothing was quoted from the mismatched read, so reading again is safe; every other block stops here.
      if (!(error instanceof SnapshotMismatch)) throw error;
    }
  }
  throw new ManualBuyPreviewBlocked("Devnet moved before simulation could use the quote snapshot. Verify and preview again.");
}

/** Compose three already-quoted swaps into one legacy wallet transaction. Caller must simulate and verify one coherent snapshot. */
export async function composeAtomicNoTransaction(input:{client:PmAmmClient;wallet:PublicKey;markets:[PublicKey,PublicKey,PublicKey];authorities:[PublicKey,PublicKey,PublicKey];legs:[{input:bigint;minimumOutput:bigint},{input:bigint;minimumOutput:bigint},{input:bigint;minimumOutput:bigint}];blockhash:string;missingMints?:PublicKey[];strategy?: Strategy; selling?: boolean}){
  const {client,wallet,markets,authorities,legs}=input;
  if(!PublicKey.isOnCurve(wallet.toBytes())||markets.some(market=>!market)||legs.some(leg=>leg.input<=0n||leg.minimumOutput<=0n||leg.input>BigInt(Number.MAX_SAFE_INTEGER)||leg.minimumOutput>BigInt(Number.MAX_SAFE_INTEGER)))throw new ManualBuyPreviewBlocked("Atomic basket terms are invalid.");
  const swaps=await Promise.all(markets.map((market,index)=>client.ix.swap({signer:wallet,market,direction:input.selling ? (input.strategy === "yes" ? "yesToUsdc" : "noToUsdc") : (input.strategy === "yes" ? "usdcToYes" : "usdcToNo"),amountIn:legs[index]!.input,minOutput:legs[index]!.minimumOutput,creatorAuthority:authorities[index]!,collateralMint:client.collateralMint})));
  const creates=(input.missingMints??[]).map(mint=>createAssociatedTokenAccountIdempotentInstruction(wallet,getAssociatedTokenAddressSync(mint,wallet),wallet,mint));
  const transaction=new Transaction({feePayer:wallet,recentBlockhash:input.blockhash}).add(ComputeBudgetProgram.setComputeUnitLimit({units:1_400_000}),...creates,...swaps);
  const message=transaction.compileMessage(),unsigned=new VersionedTransaction(message),packetBytes=unsigned.serialize().length;
  if(message.header.numRequiredSignatures!==1||!message.accountKeys[0]?.equals(wallet)||packetBytes>PACKET_DATA_SIZE)throw new ManualBuyPreviewBlocked("The all-three-leg transaction exceeds the supported legacy wallet format.");
  return {transaction,unsigned,packetBytes,swapCount:swaps.length,createdMints:(input.missingMints??[]).map(mint=>mint.toBase58())};
}

/** Quote, compose, simulate, and verify all three legs against one bank snapshot. */
export async function prepareAtomicManualBuy(input: PreviewInput, approval?: AtomicApproval) {
  return prepareAtomicBasket(input, undefined, approval);
}

export async function prepareAtomicBasketExit(input: PreviewInput, quantities: readonly { sell: bigint; wallet: bigint }[], approval?: AtomicApproval) {
  const { preview, ...prepared } = await prepareAtomicBasket(input, quantities, approval);
  return {
    ...prepared, preview: { ...preview, strategy: preview.strategy, slot: preview.slot, expiresAtMs: preview.expiresAtMs, legs: preview.legs,
    minimumProceedsMicro: preview.protectedPayoutMicro, simulatedProceedsMicro: preview.simulatedCollateralMicro,
    networkFeeLamports: preview.networkFeeLamports, accountRentLamports: preview.accountRentLamports },
  };
}

async function prepareAtomicBasket(input: PreviewInput, exit?: readonly { sell: bigint; wallet: bigint }[], approval?: AtomicApproval) {
  const {client,network,wallet,groupAddress,markets,budgetMicro}=input;
  if(markets.length!==ATOMIC_LEGS)throw new ManualBuyPreviewBlocked("One transaction holds a three-outcome basket only. Approve each buy separately.");
  assertDevnetSendAllowed({...network,genesisHash:await client.connection.getGenesisHash()});
  const startedAt=Date.now(),recent=await client.connection.getLatestBlockhashAndContext("confirmed");
  const outcomeMints=markets.flatMap(market=>[client.yesMint(market),client.noMint(market)]),mints=[client.collateralMint,...outcomeMints];
  const atas=mints.map(mint=>getAssociatedTokenAddressSync(mint,wallet));
  const keys=[groupAddress,...markets,SYSVAR_CLOCK_PUBKEY,wallet,...mints,...atas];
  const snapshot=await client.connection.getMultipleAccountsInfoAndContext(keys,{commitment:"confirmed",minContextSlot:recent.context.slot});
  const [groupInfo,...rest]=snapshot.value,marketInfos=rest.slice(0,3),clockInfo=rest[3],walletInfo=rest[4],mintInfos=rest.slice(5,12),tokenInfos=rest.slice(12);
  if(snapshot.context.slot<recent.context.slot||!walletInfo||!walletInfo.owner.equals(SystemProgram.programId))throw new ManualBuyPreviewBlocked("Atomic wallet snapshot is unavailable.");
  const nowUnix=chainClock(accountData(clockInfo,SYSVAR_OWNER,"Chain clock unavailable."),snapshot.context.slot);
  const group=client.program.coder.accounts.decode("groupMarket",accountData(groupInfo,client.programId,"Invalid group account.")) as GroupMarketAccount;
  if(group.legCount!==3||!group.legs.slice(0,3).every((market,index)=>market.equals(markets[index]!)))throw new ManualBuyPreviewBlocked("Group markets changed during atomic preparation.");
  const accounts=marketInfos.map((info,index)=>{
    const account=client.program.coder.accounts.decode("market",accountData(info,client.programId,"Invalid market account.")) as MarketAccount;
    if(!account.authority.equals(group.authority)||!account.yesMint.equals(client.yesMint(markets[index]!))||!account.noMint.equals(client.noMint(markets[index]!))||!account.vault.equals(client.marketVault(markets[index]!)))throw new ManualBuyPreviewBlocked("Market identity changed during atomic preparation.");
    return account;
  }) as [MarketAccount,MarketAccount,MarketAccount];
  const observed=mapGroupAccount({programId:network.programId,groupAddress:groupAddress.toBase58(),group,markets:accounts,slot:String(snapshot.context.slot),observedAtUnix:nowUnix});
  const decision=classifyGroup(observed,{programId:network.programId,collateralMint:network.collateralMint,nowUnix,source:input.source,approval:"approved",approvedFingerprint:input.fingerprint,quoteValidated:false,chainHalted:false});
  if(!decision.integrityOk)throw new ManualBuyPreviewBlocked("Reviewed market failed integrity or lifecycle checks.");
  const evaluation = exit || approval ? null : evaluatePurchase(accounts, input, nowUnix);
  if (exit && (exit.length !== 3 || exit.some(leg => leg.sell <= 0n || leg.sell > leg.wallet || leg.sell > BigInt(Number.MAX_SAFE_INTEGER)))) {
    throw new ManualBuyPreviewBlocked("Three verified outcome quantities are required.");
  }
  if(!tokenInfos[0]||!tokenInfos[0]!.owner.equals(TOKEN_PROGRAM_ID))throw new ManualBuyPreviewBlocked("Collateral account is unavailable.");
  const before = mints.map((mint, index) => {
    const mintData = accountData(mintInfos[index], TOKEN_PROGRAM_ID, "Invalid basket mint.");
    if (mintData.length !== MintLayout.span) throw new ManualBuyPreviewBlocked("Invalid basket mint layout.");
    const decoded = MintLayout.decode(mintData);
    if (decoded.decimals !== 6 || !decoded.isInitialized) throw new ManualBuyPreviewBlocked("Basket mint must be initialized with six decimals.");
    const info = tokenInfos[index];
    return info ? tokenAmount(accountData(info, TOKEN_PROGRAM_ID, "Invalid wallet token account."), wallet, mint) : null;
  });
  if (before[0] == null || (evaluation && before[0] < evaluation.totalSpendMicro)) throw new ManualBuyPreviewBlocked("Insufficient mUSDC for the complete basket.");
  if (exit && before.some(balance => balance === null)) throw new ManualBuyPreviewBlocked("All swap token accounts must exist to estimate an exit.");
  if (exit && exit.some((leg, i) => before[1 + i * 2 + (input.strategy === "yes" ? 0 : 1)] !== leg.wallet)) {
    throw new ManualBuyPreviewBlocked("Basket balances changed or include unsupported token accounts.");
  }
  const missing = mints.filter((_, index) => !tokenInfos[index]);
  const legs = (exit ? exit.map((leg, i) => {
    const quote = quoteSwap(accounts[i]!, input.strategy === "yes" ? "yesToUsdc" : "noToUsdc", Number(leg.sell), nowUnix);
    const floor = minOutput(quote);
    if (!Number.isSafeInteger(floor) || floor <= 0) throw new ManualBuyPreviewBlocked("No positive exit floor for a basket leg.");
    return { input: leg.sell, minimumOutput: BigInt(floor) };
  }) : (evaluation?.legs ?? []).map(leg => ({ input: leg.input, minimumOutput: leg.minimumOutput }))) as Parameters<typeof composeAtomicNoTransaction>[0]["legs"];
  const approvedLegs = approval?.legs.map(leg => ({ input: BigInt(leg.inputMicro), minimumOutput: BigInt(leg.minimumOutputMicro) }));
  if (approvedLegs) {
    if (approvedLegs.length !== 3 || approvedLegs.some((leg, i) => {
      if (leg.input <= 0n || leg.minimumOutput <= 0n) return true;
      if (exit && leg.input !== exit[i]?.sell) return true;
      if (leg.input > BigInt(Number.MAX_SAFE_INTEGER)) return true;
      const direction = exit ? (input.strategy === "yes" ? "yesToUsdc" : "noToUsdc")
        : (input.strategy === "yes" ? "usdcToYes" : "usdcToNo");
      const floor = minOutput(quoteSwap(accounts[i]!, direction, Number(leg.input), nowUnix));
      return !Number.isSafeInteger(floor) || BigInt(floor) < leg.minimumOutput;
    })) throw new ManualBuyPreviewBlocked("The approved quantities or minimum outputs could not be refreshed.");
    if (!exit) {
      const spend = approvedLegs.reduce((sum, leg) => sum + leg.input, 0n);
      const floors = approvedLegs.map(leg => leg.minimumOutput).sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
      const protectedPayout = input.strategy === "yes" ? floors[0]! : floors[0]! + floors[1]!;
      if (spend > budgetMicro || protectedPayout <= spend) throw new ManualBuyPreviewBlocked("The approved trade is outside the protected budget.");
    }
    legs.splice(0, 3, ...approvedLegs);
  }
  const composed = approval ? {
    unsigned: approval.transaction, transaction: Transaction.from(approval.transaction.serialize()),
    packetBytes: approval.transaction.serialize().length,
  } : await composeAtomicNoTransaction({ client, wallet, markets: markets as [PublicKey, PublicKey, PublicKey], authorities: accounts.map(account => account.authority) as [PublicKey, PublicKey, PublicKey],
    legs, blockhash: recent.value.blockhash, missingMints: missing, strategy: input.strategy, selling: Boolean(exit) });
  const [fee, simulation, baseline] = await Promise.all([
    client.connection.getFeeForMessage(composed.unsigned.message, "confirmed"),
    client.connection.simulateTransaction(composed.unsigned, {
      commitment: "confirmed", minContextSlot: snapshot.context.slot, sigVerify: Boolean(approval), replaceRecentBlockhash: false,
      accounts: { encoding: "base64", addresses: [...atas, wallet].map(String) },
    }),
    client.connection.getMultipleAccountsInfoAndContext(keys, { commitment: "confirmed", minContextSlot: snapshot.context.slot }),
  ]);
  if (simulation.value.err && simulation.value.logs?.some(line => line.includes("exceeded CUs meter"))) {
    throw new ManualBuyPreviewBlocked(exit
      ? "Selling these three legs in one transaction exceeds Solana's compute limit."
      : "Buying these three legs in one transaction exceeds Solana's compute limit. You can approve each buy separately.");
  }
  const simulationSlot = simulation.context.slot;
  const startingBank = simulationSlot === snapshot.context.slot ? snapshot : baseline;
  if (simulationSlot < snapshot.context.slot || startingBank.context.slot !== simulationSlot ||
      startingBank.value.length !== snapshot.value.length || snapshot.value.some((value, index) => {
        if (keys[index]?.equals(SYSVAR_CLOCK_PUBKEY)) return false;
        const current = startingBank.value[index];
        if (!value || !current) return value !== current;
        return !value.owner.equals(current.owner) || value.executable !== current.executable ||
          value.lamports !== current.lamports || !value.data.equals(current.data);
      }) || simulation.value.err || !simulation.value.accounts || simulation.value.accounts.length !== atas.length + 1 ||
      fee.value === null || fee.context.slot < snapshot.context.slot) {
    throw new ManualBuyPreviewBlocked("Atomic simulation did not verify against unchanged quoted accounts.");
  }
  const simulationUnix = chainClock(accountData(startingBank.value[4], SYSVAR_OWNER, "Simulation clock is unavailable."), simulationSlot);
  if (simulationUnix < nowUnix || simulationUnix - nowUnix >= QUOTE_MAX_AGE_SECONDS || simulationUnix >= observed.endUnix) {
    throw new ManualBuyPreviewBlocked("Atomic simulation missed the trading window.");
  }
  let accountRent = 0n;
  const after=simulation.value.accounts.slice(0,atas.length).map((post,index)=>{
    if(!post||post.owner!==TOKEN_PROGRAM_ID.toBase58()||!Array.isArray(post.data)||post.data[1]!=="base64")throw new ManualBuyPreviewBlocked("Atomic simulation returned invalid token accounts.");
    const previous = tokenInfos[index];
    const lamports = checkedLamports(post.lamports);
    if (post.executable || (previous ? lamports !== checkedLamports(previous.lamports) : lamports <= 0n)) throw new ManualBuyPreviewBlocked("Atomic simulation returned unexpected account rent.");
    if (!previous) accountRent += lamports;
    return tokenAmount(Buffer.from(post.data[0],"base64"),wallet,mints[index]!);
  });
  const payer = simulation.value.accounts[atas.length];
  if (!payer || payer.executable || payer.owner !== SystemProgram.programId.toBase58() ||
      checkedLamports(walletInfo.lamports) - checkedLamports(payer.lamports) !== checkedLamports(fee.value) + accountRent) {
    throw new ManualBuyPreviewBlocked("Atomic SOL debit differs from network fee and account rent.");
  }
  if (approval && (BigInt(fee.value) > BigInt(approval.networkFeeLamports) || accountRent > BigInt(approval.accountRentLamports))) {
    throw new ManualBuyPreviewBlocked("Network fee or account rent increased. Review a new preparation.");
  }
  const collateralDelta = after[0]! - before[0]!;
  const exitFloor = legs.reduce((sum, leg) => sum + leg.minimumOutput, 0n);
  if (exit ? collateralDelta < exitFloor : -collateralDelta !== legs.reduce((sum, leg) => sum + leg.input, 0n)) {
    throw new ManualBuyPreviewBlocked("Atomic collateral change disagrees with the quote.");
  }
  for (let leg = 0; leg < 3; leg++) {
    const yes = 1 + leg * 2;
    const selected = input.strategy === "yes" ? yes : yes + 1;
    const other = input.strategy === "yes" ? yes + 1 : yes;
    const outcomeDelta = after[selected]! - (before[selected] ?? 0n);
    if ((exit ? outcomeDelta !== -legs[leg]!.input : outcomeDelta < legs[leg]!.minimumOutput) || after[other] !== (before[other] ?? 0n)) {
      throw new ManualBuyPreviewBlocked(`Atomic leg ${leg + 1} did not match the approved outcome balances.`);
    }
  }
  const cutoff=observed.endUnix-(decision.lane==="regular"?REGULAR_CUTOFF_SECONDS:0),expiresAtMs=startedAt+Math.min(QUOTE_MAX_AGE_SECONDS,cutoff-nowUnix)*1000;
  if(simulationUnix>=cutoff || Date.now()>=expiresAtMs)throw new ManualBuyPreviewBlocked("Atomic quote expired during simulation.");
  const approveByMs = startedAt + Math.min(30, cutoff - nowUnix) * 1000;
  const floors = legs.map(leg => leg.minimumOutput).sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
  const spend = exit ? 0n : -collateralDelta;
  const payout = exit ? exitFloor : input.strategy === "yes" ? floors[0]! : floors[0]! + floors[1]!;
  return {
    preview: {
      approveByMs, strategy: input.strategy ?? "no", wallet: wallet.toBase58(), groupAddress: groupAddress.toBase58(),
      budgetMicro: budgetMicro.toString(), observedAtUnix: nowUnix, slot: simulationSlot, expiresAtMs, cutoffUnix: cutoff,
      spendMicro: spend.toString(), protectedPayoutMicro: payout.toString(),
      protectedSurplusMicro: (payout - spend).toString(),
      optimisticSurplusMicro: (evaluation?.optimisticSurplusMicro ?? payout - spend).toString(),
      simulatedCollateralMicro: collateralDelta.toString(), networkFeeLamports: String(fee.value), accountRentLamports: accountRent.toString(),
      legs: legs.map((leg, index) => ({
        market: markets[index]!.toBase58(), authority: accounts[index]!.authority.toBase58(),
        mint: (input.strategy === "yes" ? client.yesMint(markets[index]!) : client.noMint(markets[index]!)).toBase58(),
        inputMicro: leg.input.toString(), minimumOutputMicro: leg.minimumOutput.toString(),
      })),
      packetBytes: composed.packetBytes, unitsConsumed: simulation.value.unitsConsumed ?? null,
    },
    unsignedTransaction: composed.unsigned.serialize(), transaction: composed.transaction,
    lastValidBlockHeight: recent.value.lastValidBlockHeight, blockhashContextSlot: recent.context.slot,
  };
}

/** Decode and check the live group and its markets against the basket, at the bank that was read. */
function liveGroup(input: Pick<PreviewInput, "client" | "network" | "groupAddress" | "markets" | "source" | "fingerprint">,
  groupInfo: AccountInfo<Buffer> | null | undefined, marketInfos: readonly (AccountInfo<Buffer> | null | undefined)[],
  clockInfo: AccountInfo<Buffer> | null | undefined, slot: number) {
  const { client, groupAddress, markets } = input;
  const nowUnix = chainClock(accountData(clockInfo, SYSVAR_OWNER, "Chain clock is unavailable."), slot);
  const group = client.program.coder.accounts.decode("groupMarket", accountData(groupInfo, client.programId, "Invalid PREDICT group account.")) as GroupMarketAccount;
  const accounts = marketInfos.map((info, index) => {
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
  return { nowUnix, accounts, cutoff: observed.endUnix - (decision.lane === "regular" ? REGULAR_CUTOFF_SECONDS : 0) };
}

// Each buy reads its three mints and then the wallet's three token accounts for them.
const LEG_KEYS = 6, LEG_MINTS = 3;

async function previewAtCurrentBank(input: PreviewInput, count: number) {
  const { client, wallet, groupAddress, markets, budgetMicro } = input;
  const planned = plannedLeg(input), priorLegs = planned.prior;
  const batch = [planned.legIndex, ...planned.rest].slice(0, count);
  const alreadySpent = priorLegs.reduce((sum, leg) => sum + leg.spent, 0n);
  const { connection } = client;
  const plans = batch.map(legIndex => {
    const market = markets[legIndex]!;
    const mints = [client.collateralMint, client.yesMint(market), client.noMint(market)] as const;
    return { legIndex, market, mints, atas: mints.map(mint => getAssociatedTokenAddressSync(mint, wallet)) };
  });
  const recent = await connection.getLatestBlockhashAndContext("confirmed");
  const readStartedAtMs = Date.now();
  const strategy = input.strategy ?? "no";
  const selected = strategy === "yes" ? 1 : 2;
  const other = selected === 1 ? 2 : 1;
  const priorMints = priorLegs.map(prior => strategy === "yes" ? client.yesMint(markets[prior.leg]!) : client.noMint(markets[prior.leg]!));
  const keys = [groupAddress, ...markets, SYSVAR_CLOCK_PUBKEY, wallet, ...plans.flatMap(plan => [...plan.mints, ...plan.atas])];
  keys.push(...priorMints.map(mint => getAssociatedTokenAddressSync(mint, wallet)));
  const { context, value } = await connection.getMultipleAccountsInfoAndContext(keys, {
    commitment: "confirmed", minContextSlot: recent.context.slot,
  });
  if (!supportedOutcomeCount(markets.length)) throw new ManualBuyPreviewBlocked("This market has an unsupported number of outcomes.");
  const groupInfo = value[0], marketInfos = value.slice(1, 1 + markets.length);
  const [clockInfo, walletInfo, ...tokenInfos] = value.slice(1 + markets.length);
  for (const [index, info] of tokenInfos.splice(plans.length * LEG_KEYS).entries()) {
    const mint = priorMints[index]!, prior = priorLegs[index];
    const account = accountData(info, TOKEN_PROGRAM_ID, "A reconciled outcome token account is unavailable.");
    if (!prior || tokenAmount(account, wallet, mint) !== prior.walletNo || prior.walletNo < prior.acquired) {
      throw new ManualBuyPreviewBlocked("A previous wallet holding changed since reconciliation.");
    }
  }
  const slot = context.slot;
  if (!Number.isSafeInteger(slot) || slot < recent.context.slot) throw new ManualBuyPreviewBlocked("Devnet did not return a current bank.");
  const { nowUnix, accounts, cutoff } = liveGroup(input, groupInfo, marketInfos, clockInfo, slot);

  const basket = input.outcome ? evaluateOutcome(accounts, input, nowUnix) : evaluatePurchase(accounts, input, nowUnix);

  accountData(walletInfo, SystemProgram.programId, "Wallet needs a funded devnet SOL account.");
  const availableLamports = checkedLamports(walletInfo!.lamports);
  if (tokenInfos.length !== plans.length * LEG_KEYS) throw new ManualBuyPreviewBlocked("Wallet token accounts could not be read.");
  const built = [];
  for (const [index, plan] of plans.entries()) {
    const { legIndex, market, mints, atas } = plan;
    const infos = tokenInfos.slice(index * LEG_KEYS, (index + 1) * LEG_KEYS);
    for (const info of infos.slice(0, LEG_MINTS)) {
      const data = accountData(info, TOKEN_PROGRAM_ID, "A required mint is missing or invalid.");
      if (data.length !== MintLayout.span) throw new ManualBuyPreviewBlocked("Invalid mint layout.");
      const mint = MintLayout.decode(data);
      if (mint.decimals !== 6 || !mint.isInitialized) throw new ManualBuyPreviewBlocked("Expected initialized six-decimal PREDICT mints.");
    }
    if (!infos[LEG_MINTS]) throw new ManualBuyPreviewBlocked("Wallet needs a funded devnet mUSDC associated token account.");
    const before = mints.map((mint, i) => {
      const info = infos[LEG_MINTS + i];
      if (!info) return null;
      return {
        amount: tokenAmount(accountData(info, TOKEN_PROGRAM_ID, "Invalid wallet token account."), wallet, mint),
        lamports: checkedLamports(info.lamports),
      };
    });
    // The whole quoted basket has to be affordable, which covers every buy of a batch.
    if (before[0]!.amount < basket.totalSpendMicro - alreadySpent) throw new ManualBuyPreviewBlocked("Wallet has insufficient mUSDC for the quoted basket.");

    const leg = basket.legs[legIndex];
    if (!leg) throw new ManualBuyPreviewBlocked("The quote does not cover every buy of this approval.");
    const swap = await client.ix.swap({
      signer: wallet, market, direction: strategy === "yes" ? "usdcToYes" : "usdcToNo", amountIn: leg.input, minOutput: leg.minimumOutput,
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
    built.push({ ...plan, before, leg, message, unsigned, packetBytes });
  }

  const expiresAtMs = readStartedAtMs + Math.min(APPROVAL_WINDOW_SECONDS, cutoff - nowUnix) * 1_000;
  // The first buy of a batch keeps the ordinary approval window; the later ones wait for it to confirm.
  const sendByMs = readStartedAtMs + Math.min(BATCH_SEND_WINDOW_SECONDS, cutoff - nowUnix) * 1_000;
  if (Date.now() >= expiresAtMs) return null;
  const clockIndex = keys.findIndex(key => key.equals(SYSVAR_CLOCK_PUBKEY));
  const checked = await Promise.all(built.map(async ({ legIndex, market, mints, atas, before, leg, message, unsigned, packetBytes }) => {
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
    const simulatedOutput = after[selected]! - (before[selected]?.amount ?? 0n);
    if (simulatedSpend !== leg.input || simulatedOutput < leg.minimumOutput || after[other] !== (before[other]?.amount ?? 0n)) {
      throw new ManualBuyPreviewBlocked("Simulated balances did not satisfy the committed input, output floor or unchanged opposite outcome balance.");
    }
    const preview = {
      strategy, simulationOnly: true as const, quoteAcceptanceThreshold: null,
      wallet: wallet.toBase58(), groupAddress: groupAddress.toBase58(), marketAddress: market.toBase58(), outputMint: mints[selected].toBase58(),
      creatorAuthority: accounts[legIndex]!.authority.toBase58(),
      legIndex, remainingBudgetMicro: (budgetMicro - alreadySpent).toString(),
      decimals: 6, quoteSlot: String(slot), simulationSlot: String(simulationSlot), quotedAtChainUnix: nowUnix, simulatedAtChainUnix: simulationUnix, cutoffUnix: cutoff, expiresAtMs,
      /** Set on the buys of one approval: where this buy sits, and how late the ones after the first may be sent. */
      batch: batch.length > 1 ? { index: batch.indexOf(legIndex), size: batch.length, sendByMs } : null,
      budgetMicro: budgetMicro.toString(), totalQuotedBasketSpendMicro: basket.totalSpendMicro.toString(),
      protectedSurplusMicro: basket.protectedSurplusMicro.toString(), optimisticSurplusMicro: basket.optimisticSurplusMicro.toString(),
      lockedLossMicro: ("lockedLossMicro" in basket ? basket.lockedLossMicro : 0n).toString(),
      worstIfStoppedMicro: "worstIfStoppedMicro" in basket && basket.worstIfStoppedMicro !== null ? basket.worstIfStoppedMicro.toString() : null,
      inputMicro: leg.input.toString(), expectedOutputMicro: leg.expectedOutput.toString(), minimumOutputMicro: leg.minimumOutput.toString(),
      quotedSwapFeeMicro: leg.fee.toString(), simulatedSpendMicro: simulatedSpend.toString(), simulatedOutputMicro: simulatedOutput.toString(),
      observedQuoteGapPpb: proofQuoteGapPpb(leg.expectedOutput.toString(), simulatedOutput.toString()),
      networkFeeLamports: networkFee.toString(), accountRentLamports: accountRent.toString(),
      simulatedAccountCreations: atas.filter((_, i) => !before[i]).map(String),
      packetBytes, unitsConsumed: simulation.value.unitsConsumed ?? null,
      // Present only when backing one outcome: the position's payouts once every buy has filled at its minimum.
      outcome: "outcome" in basket ? {
        target: basket.outcome.target, route: basket.outcome.route, spendMicro: basket.outcome.spendMicro.toString(),
        winPayoutMicro: basket.outcome.winPayoutMicro.toString(), otherwisePayoutMicro: basket.outcome.otherwisePayoutMicro.toString(),
        allNoPayoutMicro: basket.outcome.allNoPayoutMicro.toString(), atRiskMicro: basket.outcome.atRiskMicro.toString(),
      } : null,
    };
    return { preview, transaction: unsigned, blockhashContextSlot: recent.context.slot, lastValidBlockHeight: recent.value.lastValidBlockHeight };
  }));
  if (checked.some(result => result === null)) return null;
  const previews = checked.flatMap(result => result ? [result] : []);
  // Each simulation started from the same wallet balance, so the fees and rent of a batch are added up here.
  const lamportsNeeded = previews.reduce((sum, { preview }) => sum + BigInt(preview.networkFeeLamports) + BigInt(preview.accountRentLamports), 0n);
  if (availableLamports < lamportsNeeded) throw new ManualBuyPreviewBlocked("Wallet has insufficient SOL for the fees and account rent of these buys.");
  return previews;
}

/**
 * Before a buy that was signed earlier in a batch is sent: the market is unchanged and still open, the
 * wallet still holds what the earlier buys of the basket bought, and the signed bytes still execute at the
 * current price. The transaction itself enforces its input and minimum, so a clean simulation means the
 * current price still gives at least the minimum.
 */
export async function recheckSignedBuy(input: Pick<PreviewInput, "client" | "network" | "wallet" | "groupAddress" | "markets" | "source" | "fingerprint" | "strategy"> & {
  transaction: VersionedTransaction; held: readonly { leg: number; walletNo: bigint }[];
}) {
  const { client, network, wallet, groupAddress, markets } = input, { connection } = client;
  assertDevnetSendAllowed({ ...network, genesisHash: await connection.getGenesisHash() });
  if (!supportedOutcomeCount(markets.length)) throw new ManualBuyPreviewBlocked("This market has an unsupported number of outcomes.");
  const heldMints = input.held.map(held => (input.strategy ?? "no") === "yes" ? client.yesMint(markets[held.leg]!) : client.noMint(markets[held.leg]!));
  const keys = [groupAddress, ...markets, SYSVAR_CLOCK_PUBKEY, ...heldMints.map(mint => getAssociatedTokenAddressSync(mint, wallet))];
  const { context, value } = await connection.getMultipleAccountsInfoAndContext(keys, { commitment: "confirmed" });
  const { nowUnix, cutoff } = liveGroup(input, value[0], value.slice(1, 1 + markets.length), value[1 + markets.length], context.slot);
  if (nowUnix >= cutoff) throw new ManualBuyPreviewBlocked("Trading on this market has closed.");
  for (const [index, info] of value.slice(2 + markets.length).entries()) {
    const account = accountData(info, TOKEN_PROGRAM_ID, "A reconciled outcome token account is unavailable.");
    if (tokenAmount(account, wallet, heldMints[index]!) !== input.held[index]!.walletNo) throw new ManualBuyPreviewBlocked("A previous wallet holding changed since reconciliation.");
  }
  const simulation = await connection.simulateTransaction(input.transaction, {
    commitment: "confirmed", minContextSlot: context.slot, sigVerify: true, replaceRecentBlockhash: false,
  });
  if (!Number.isSafeInteger(simulation.context.slot) || simulation.context.slot < context.slot) throw new ManualBuyPreviewBlocked("Devnet did not return a current bank.");
  if (simulation.value.err) {
    const reason = JSON.stringify(simulation.value.err);
    // The reason is kept in the server log: the two causes need different fixes and look the same to the holder otherwise.
    console.warn(`A signed buy failed its check before sending: ${reason}`, (simulation.value.logs ?? []).slice(-6));
    throw new ManualBuyPreviewBlocked(reason.includes("BlockhashNotFound")
      ? "The approval expired before this buy's turn came, so it was not sent."
      : "The price moved past this buy's limit, so it was not sent.");
  }
  return { slot: simulation.context.slot };
}

export type ManualLegPreview = Awaited<ReturnType<typeof prepareManualBuy>>["preview"];
