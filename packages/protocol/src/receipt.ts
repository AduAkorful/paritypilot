import type { BorshInstructionCoder } from "@anchor-lang/core";
import type { PmAmmClient, MarketAccount } from "@pm-amm/sdk";
import type { WalletReceipt } from "@paritypilot/domain";
import { ComputeBudgetProgram, PublicKey, type ParsedTransactionWithMeta } from "@solana/web3.js";
import { ASSOCIATED_TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { assertDevnetSendAllowed, type NetworkConfig } from "./network.js";

const protocolDao = new PublicKey("4qXyczAr5DuBVaHUwmZT5Xt6hgQ6RwqBYcFGtrv8QEph");

export type ReceiptMarket = { market: string; yesMint: string; noMint: string };
export type ReceiptDecoder = (data: string) => { name: string; data: Record<string, unknown> } | null;

/** Pure decoder of finalized RPC data. Unknown instruction combinations retain unknown economics. */
export function normalizeWalletReceipt(args: {
  transaction: ParsedTransactionWithMeta; signature: string; wallet: string; transactionIndex: number;
  programId: string; collateralMint: string; market: ReceiptMarket; decode: ReceiptDecoder;
}): WalletReceipt {
  const { transaction: tx, wallet, market } = args;
  if (tx.transaction.signatures[0] !== args.signature || !tx.meta || !Number.isSafeInteger(tx.slot) || tx.slot < 0 || !Number.isSafeInteger(args.transactionIndex) || args.transactionIndex < 0) throw new Error("Invalid transaction receipt");
  if (!tx.meta.preTokenBalances || !tx.meta.postTokenBalances) throw new Error("Token balance metadata unavailable");
  const known = new Set([args.collateralMint, market.yesMint, market.noMint]);
  const rows = new Map<number, { mint: string; pre?: string; post?: string }>();
  let otherAssetChanges = false;
  for (const [side, balances] of [["pre", tx.meta.preTokenBalances], ["post", tx.meta.postTokenBalances]] as const) for (const row of balances) {
    if (!row.owner && known.has(row.mint)) throw new Error("Token owner metadata unavailable");
    if (row.owner !== wallet) continue;
    if (!known.has(row.mint)) { otherAssetChanges = true; continue; }
    if (row.uiTokenAmount.decimals !== 6 || !/^\d+$/.test(row.uiTokenAmount.amount) || (row.programId && row.programId !== TOKEN_PROGRAM_ID.toBase58())) throw new Error("Unexpected token units or program");
    const existing = rows.get(row.accountIndex) ?? { mint: row.mint };
    if (existing.mint !== row.mint || existing[side] !== undefined) throw new Error("Ambiguous token metadata");
    existing[side] = row.uiTokenAmount.amount; rows.set(row.accountIndex, existing);
  }
  // Ownership changes on a token account must not be mistaken for newly minted/burned tokens.
  for (const [index] of rows) for (const balances of [tx.meta.preTokenBalances, tx.meta.postTokenBalances]) {
    const row = balances.find(r => r.accountIndex === index);
    if (row && row.owner !== wallet) throw new Error("Token account ownership changed");
  }
  const balances = [...rows].sort(([a], [b]) => a - b).map(([index, row]) => {
    const account = tx.transaction.message.accountKeys[index]?.pubkey.toBase58();
    if (!account) throw new Error("Missing token account key");
    return { account, mint: row.mint, decimals: 6 as const, preMicro: row.pre ?? "0", postMicro: row.post ?? "0" };
  });
  const walletKey = tx.transaction.message.accountKeys.find(k => k.pubkey.toBase58() === wallet);
  if (!walletKey && balances.length === 0) throw new Error("Wallet is not involved");
  if (!Number.isSafeInteger(tx.meta.fee) || tx.meta.fee < 0) throw new Error("Invalid fee metadata");
  const receipt: WalletReceipt = { cluster: "devnet", programId: args.programId, collateralMint: args.collateralMint, market: market.market, signature: args.signature, wallet, slot: String(tx.slot), transactionIndex: args.transactionIndex, finality: "finalized", outcome: tx.meta.err ? "failed" : "success", walletFeeLamports: tx.transaction.message.accountKeys[0]?.pubkey.toBase58() === wallet ? String(tx.meta.fee) : "0", balances, trade: null };
  if (tx.meta.err) {
    if (balances.some(r => r.preMicro !== r.postMicro)) throw new Error("Failed transaction changed tokens");
    return receipt;
  }
  const instructions = tx.transaction.message.instructions;
  const predict = instructions.filter(ix => ix.programId.toBase58() === args.programId);
  const simple = instructions.every(ix => {
    const id = ix.programId.toBase58();
    return id === args.programId || id === ComputeBudgetProgram.programId.toBase58() || (id === ASSOCIATED_TOKEN_PROGRAM_ID.toBase58() && "parsed" in ix && ["create", "createIdempotent"].includes(ix.parsed?.type));
  });
  if (!simple || otherAssetChanges || predict.length !== 1 || !walletKey?.signer) return receipt;
  const ix = predict[0]!;
  if (!("accounts" in ix) || ix.accounts[0]?.toBase58() !== wallet || ix.accounts[1]?.toBase58() !== market.market || ix.accounts[2]?.toBase58() !== args.collateralMint || ix.accounts[3]?.toBase58() !== market.yesMint || ix.accounts[4]?.toBase58() !== market.noMint) return receipt;
  const decoded = args.decode(ix.data);
  if (!decoded || decoded.name !== "swap") return receipt;
  const direction = Object.keys(decoded.data.direction as object ?? {}).join();
  const buy = direction === "usdcToYes" || direction === "usdcToNo", sell = direction === "yesToUsdc" || direction === "noToUsdc";
  if (!buy && !sell) return receipt;
  const mint = ["usdcToYes", "yesToUsdc"].includes(direction) ? market.yesMint : market.noMint;
  const delta = (key: string) => balances.filter(r => r.mint === key).reduce((sum, row) => sum + BigInt(row.postMicro) - BigInt(row.preMicro), 0n);
  const output = delta(mint), collateral = delta(args.collateralMint), other = delta(mint === market.yesMint ? market.noMint : market.yesMint);
  const integer = (value: unknown) => { const text = String(value); if (!/^\d+$/.test(text)) throw new Error("Invalid instruction amount"); return BigInt(text); };
  const input = integer(decoded.data.amountIn), minimum = integer(decoded.data.minOutput);
  if (other !== 0n || input <= 0n || (buy ? output <= 0n || collateral >= 0n || -collateral > input || output < minimum : output !== -input || collateral <= 0n || collateral < minimum)) return receipt;
  receipt.trade = { kind: buy ? "buy" : "sell", mint, quantityMicro: (buy ? output : -output).toString(), collateralMicro: (buy ? -collateral : collateral).toString() };
  if (!ix.accounts[9] || wallet === protocolDao.toBase58()) return receipt;
  const daoAccount = getAssociatedTokenAddressSync(new PublicKey(args.collateralMint), protocolDao, true);
  const feeIndex = tx.transaction.message.accountKeys.findIndex(key => key.pubkey.equals(daoAccount));
  if (wallet !== protocolDao.toBase58() && ix.accounts[9]?.equals(daoAccount) && feeIndex >= 0) {
    const exact = (rows: NonNullable<typeof tx.meta.preTokenBalances>) =>
      rows.find(row => row.accountIndex === feeIndex && row.owner === protocolDao.toBase58() &&
        row.mint === args.collateralMint && row.uiTokenAmount.decimals === 6 && /^\d+$/.test(row.uiTokenAmount.amount) &&
        row.programId === TOKEN_PROGRAM_ID.toBase58())?.uiTokenAmount.amount;
    const before = exact(tx.meta.preTokenBalances), after = exact(tx.meta.postTokenBalances);
    if (before !== undefined && after !== undefined && BigInt(after) >= BigInt(before)) {
      receipt.protocolFeeMicro = (BigInt(after) - BigInt(before)).toString();
    }
  }
  return receipt;
}

export async function readWalletReceipt(args: { client: PmAmmClient; network: NetworkConfig; signature: string; wallet: PublicKey; market: PublicKey }): Promise<WalletReceipt | null> {
  const { client, wallet, market } = args;
  assertDevnetSendAllowed({ ...args.network, genesisHash: await client.connection.getGenesisHash() });
  if (client.programId.toBase58() !== args.network.programId || client.collateralMint.toBase58() !== args.network.collateralMint) throw new Error("SDK identity mismatch");
  const info = await client.connection.getAccountInfo(market, "finalized");
  if (!info || !info.owner.equals(client.programId)) throw new Error("Invalid market owner");
  const account = client.program.coder.accounts.decode("market", info.data) as MarketAccount;
  if (!account.collateralMint.equals(client.collateralMint) || !account.yesMint.equals(client.yesMint(market)) || !account.noMint.equals(client.noMint(market))) throw new Error("Invalid market mints");
  const transaction = await client.connection.getParsedTransaction(args.signature, { commitment: "finalized", maxSupportedTransactionVersion: 0 });
  if (!transaction) return null; // RPC absence is not a failed transaction.
  const block = await client.connection.getBlockSignatures(transaction.slot, "finalized");
  const index = block?.signatures.indexOf(args.signature) ?? -1;
  if (index < 0) throw new Error("Finalized transaction order unavailable");
  return normalizeWalletReceipt({ transaction, signature: args.signature, wallet: wallet.toBase58(), transactionIndex: index, programId: client.programId.toBase58(), collateralMint: client.collateralMint.toBase58(), market: { market: market.toBase58(), yesMint: account.yesMint.toBase58(), noMint: account.noMint.toBase58() }, decode: data => (client.program.coder.instruction as BorshInstructionCoder).decode(data, "base58") as ReturnType<ReceiptDecoder> });
}

/** Current finalized wallet-wide token totals, including non-associated accounts. */
export async function readWalletOutcomeBalances(args: { client: PmAmmClient; network: NetworkConfig; wallet: PublicKey; market: PublicKey }) {
  const { client, wallet, market } = args;
  assertDevnetSendAllowed({ ...args.network, genesisHash: await client.connection.getGenesisHash() });
  if (client.programId.toBase58() !== args.network.programId || client.collateralMint.toBase58() !== args.network.collateralMint) throw new Error("SDK identity mismatch");
  const info = await client.connection.getAccountInfo(market, "finalized");
  if (!info || !info.owner.equals(client.programId)) throw new Error("Invalid market owner");
  const account = client.program.coder.accounts.decode("market", info.data) as MarketAccount;
  if (!account.collateralMint.equals(client.collateralMint) || !account.yesMint.equals(client.yesMint(market)) || !account.noMint.equals(client.noMint(market))) throw new Error("Invalid market mints");
  const { MintLayout, AccountLayout } = await import("@solana/spl-token");
  const mints = [account.yesMint, account.noMint];
  const mintInfos = await client.connection.getMultipleAccountsInfo(mints, "finalized");
  if (mintInfos.some(info => !info || !info.owner.equals(TOKEN_PROGRAM_ID) || info.data.length !== MintLayout.span || MintLayout.decode(info.data).decimals !== 6 || !MintLayout.decode(info.data).isInitialized)) throw new Error("Invalid mint state or decimals");
  return Promise.all(mints.map(async mint => {
    const result = await client.connection.getTokenAccountsByOwner(wallet, { mint }, { commitment: "finalized" });
    if (!Number.isSafeInteger(result.context.slot) || result.context.slot < 0) throw new Error("Invalid balance context");
    let amount = 0n; const seen = new Set<string>();
    for (const row of result.value) {
      const key = row.pubkey.toBase58();
      if (seen.has(key) || !row.account.owner.equals(TOKEN_PROGRAM_ID) || row.account.data.length !== AccountLayout.span) throw new Error("Invalid token account");
      seen.add(key);
      const decoded = AccountLayout.decode(row.account.data);
      if (!decoded.owner.equals(wallet) || !decoded.mint.equals(mint) || ![1, 2].includes(decoded.state)) throw new Error("Token account identity mismatch");
      amount += decoded.amount;
    }
    return { mint: mint.toBase58(), slot: String(result.context.slot), accounts: result.value.map(row => row.pubkey.toBase58()), quantity: { amount, decimals: 6, symbol: "OUTCOME" } };
  }));
}
