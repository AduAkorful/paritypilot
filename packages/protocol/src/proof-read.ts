import { createHash } from "node:crypto";
import { AccountLayout, MintLayout, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PublicKey, SystemProgram, type Connection, type ParsedTransactionWithMeta } from "@solana/web3.js";
import type { ProofBalances, ProofReceipt } from "@paritypilot/domain";
import { assertDevnetSendAllowed, type NetworkConfig } from "./network.js";
export type ProofWatch = { wallets: string[]; mints: string[]; requiredMints?: string[]; tokenAccounts: string[]; stateAccounts: string[] };
export type ProofObservation = ProofBalances & { states: Record<string, { owner: string; data: string } | null> };
export const messageDigest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** Full owner enumeration and account reads from one bank; never an ATA-only total. */
export async function observeProofBalances(connection: Connection, network: NetworkConfig, watch: ProofWatch, commitment: "confirmed" | "finalized", minContextSlot?: number): Promise<ProofObservation> {
  assertDevnetSendAllowed({ ...network, genesisHash: await connection.getGenesisHash() });
  const wallets = [...new Set(watch.wallets)], mints = [...new Set(watch.mints)];
  const expectedAtas = new Map(wallets.flatMap(wallet => mints.map(mint => [getAssociatedTokenAddressSync(new PublicKey(mint), new PublicKey(wallet)).toBase58(), { wallet, mint }] as const)));
  const tokens = [...new Set([...watch.tokenAccounts, ...expectedAtas.keys()])];
  const addresses = [...new Set([...wallets, ...mints, ...tokens, ...watch.stateAccounts])];
  if (addresses.length > 100 || !mints.includes(network.collateralMint) || watch.requiredMints?.some(mint => !mints.includes(mint))) throw new Error("Proof watch exceeds one-bank limits or omits collateral");
  const config = { commitment, ...(minContextSlot === undefined ? {} : { minContextSlot }) };
  const read = () => Promise.all([
    connection.getMultipleAccountsInfoAndContext(addresses.map(a => new PublicKey(a)), config),
    ...wallets.map(w => connection.getTokenAccountsByOwner(new PublicKey(w), { programId: TOKEN_PROGRAM_ID }, config)),
  ]);
  let batch = await read();
  for (let i = 1; i < 3 && batch.some(b => b.context.slot !== batch[0]!.context.slot); i++) batch = await read();
  const accountBatch = batch[0] as Awaited<ReturnType<Connection["getMultipleAccountsInfoAndContext"]>>;
  const slot = accountBatch.context.slot;
  if (!Number.isSafeInteger(slot) || slot < 0 || batch.some(b => b.context.slot !== slot) || (minContextSlot !== undefined && slot < minContextSlot)) throw new Error("Proof reads do not share a valid context slot");
  const infos = new Map(addresses.map((a, i) => [a, accountBatch.value[i] ?? null]));
  for (const mint of mints) {
    const info = infos.get(mint);
    if (!info) { if (mint === network.collateralMint || watch.requiredMints?.includes(mint)) throw new Error("Missing required mint"); continue; }
    if (!info.owner.equals(TOKEN_PROGRAM_ID) || info.data.length !== MintLayout.span) throw new Error("Invalid watched mint");
    const decoded = MintLayout.decode(info.data);
    if (!decoded.isInitialized || decoded.decimals !== 6) throw new Error("Proof mint units are not six-decimal initialized tokens");
  }
  const result: ProofObservation = { decimals: 6, slot: String(slot), wallets: {}, accounts: {}, states: {} };
  const decode = (data: Buffer, program: PublicKey) => {
    if (!program.equals(TOKEN_PROGRAM_ID) || data.length !== AccountLayout.span) throw new Error("Invalid watched token account");
    const token = AccountLayout.decode(data);
    if (![1, 2].includes(token.state) || !mints.includes(token.mint.toBase58()) || !infos.get(token.mint.toBase58())) throw new Error("Unexpected token mint or state");
    return token;
  };
  for (const [index, wallet] of wallets.entries()) {
    const info = infos.get(wallet);
    if (info && (!info.owner.equals(SystemProgram.programId) || !Number.isSafeInteger(info.lamports) || info.lamports < 0)) throw new Error("Invalid proof wallet system account");
    const values = { lamports: String(info?.lamports ?? 0), tokens: Object.fromEntries(mints.map(m => [m, "0"])), nonAssociated: Object.fromEntries(mints.map(m => [m, "0"])) };
    result.wallets[wallet] = values;
    const ownerBatch = batch[index + 1] as Awaited<ReturnType<Connection["getTokenAccountsByOwner"]>>;
    const seen = new Set<string>();
    for (const row of ownerBatch.value) {
      const address = row.pubkey.toBase58();
      if (seen.has(address) || !row.account.owner.equals(TOKEN_PROGRAM_ID) || row.account.data.length !== AccountLayout.span) throw new Error("Invalid owner token-account enumeration");
      seen.add(address);
      const raw = AccountLayout.decode(row.account.data);
      if (!raw.owner.equals(new PublicKey(wallet))) throw new Error("Token owner differs from requested wallet");
      if (!mints.includes(raw.mint.toBase58())) continue;
      const token = decode(row.account.data, row.account.owner), mint = token.mint.toBase58();
      if (token.state !== 1) throw new Error("Frozen proof holdings require investigation");
      values.tokens[mint] = (BigInt(values.tokens[mint]!) + token.amount).toString();
      if (address !== getAssociatedTokenAddressSync(token.mint, token.owner).toBase58()) values.nonAssociated[mint] = (BigInt(values.nonAssociated[mint]!) + token.amount).toString();
      result.accounts[address] = { owner: wallet, mint, amount: token.amount.toString() };
      if (infos.has(address) && (!infos.get(address) || !infos.get(address)!.data.equals(row.account.data))) throw new Error("Owner enumeration differs from watched account");
    }
  }
  for (const address of tokens) {
    const info = infos.get(address);
    if (!info) { if (result.accounts[address]) throw new Error("Owner enumeration contradicts absent watched account"); result.accounts[address] = null; continue; }
    const token = decode(info.data, info.owner), expected = expectedAtas.get(address);
    if (expected && (token.owner.toBase58() !== expected.wallet || token.mint.toBase58() !== expected.mint)) throw new Error("Watched ATA owner/mint mismatch");
    result.accounts[address] = { owner: token.owner.toBase58(), mint: token.mint.toBase58(), amount: token.amount.toString() };
  }
  for (const address of watch.stateAccounts) {
    const info = infos.get(address);
    if (info && !info.owner.equals(new PublicKey(network.programId))) throw new Error("Wrong-owner proof market/group state");
    result.states[address] = info ? { owner: info.owner.toBase58(), data: info.data.toString("base64") } : null;
  }
  return result;
}

/** Normalize all transaction token rows, not just the first row for an owner/mint. */
export function normalizeProofReceipt(tx: ParsedTransactionWithMeta, signature: string, watch: ProofWatch): ProofReceipt {
  if (tx.transaction.signatures[0] !== signature || !tx.meta || !tx.meta.preTokenBalances || !tx.meta.postTokenBalances || !Number.isSafeInteger(tx.slot) || !Number.isSafeInteger(tx.meta.fee)) throw new Error("Incomplete finalized proof receipt");
  const receipt: ProofReceipt = { decimals: 6, slot: String(tx.slot), signature, failed: tx.meta.err !== null, feePayer: tx.transaction.message.accountKeys[0]!.pubkey.toBase58(), feeLamports: String(tx.meta.fee), tokenDeltas: {}, solDeltas: {}, accountDeltas: {} };
  const rows = new Map<number, { mint: string; owner: string; pre: bigint; post: bigint }>();
  for (const [side, balances] of [["pre", tx.meta.preTokenBalances], ["post", tx.meta.postTokenBalances]] as const) {
    const seen = new Set<number>();
    for (const row of balances) {
      if (seen.has(row.accountIndex)) throw new Error("Repeated token metadata row"); seen.add(row.accountIndex);
      if (!row.owner || !/^\d+$/.test(row.uiTokenAmount.amount)) throw new Error("Token owner/amount metadata unavailable");
      if (!watch.mints.includes(row.mint)) {
        if (watch.wallets.includes(row.owner)) throw new Error("Unexpected proof wallet token mint in transaction");
        continue;
      }
      if (row.uiTokenAmount.decimals !== 6 || (row.programId && row.programId !== TOKEN_PROGRAM_ID.toBase58())) throw new Error("Unexpected token metadata units/program");
      const previous = rows.get(row.accountIndex) ?? { mint: row.mint, owner: row.owner, pre: 0n, post: 0n };
      if (previous.mint !== row.mint || previous.owner !== row.owner) throw new Error("Token ownership or mint changed during transaction");
      previous[side] = BigInt(row.uiTokenAmount.amount); rows.set(row.accountIndex, previous);
    }
  }
  for (const [index, row] of rows) {
    const address = tx.transaction.message.accountKeys[index]?.pubkey.toBase58(); if (!address) throw new Error("Missing token-account key");
    const delta = row.post - row.pre;
    receipt.accountDeltas[address] = delta.toString();
    if (watch.wallets.includes(row.owner)) {
      const deltas = receipt.tokenDeltas[row.owner] ??= {};
      deltas[row.mint] = (BigInt(deltas[row.mint] ?? "0") + delta).toString();
    }
  }
  for (const wallet of watch.wallets) {
    const index = tx.transaction.message.accountKeys.findIndex(k => k.pubkey.toBase58() === wallet);
    if (index < 0) { receipt.solDeltas[wallet] = "0"; continue; }
    const pre = tx.meta.preBalances[index], post = tx.meta.postBalances[index];
    if (!Number.isSafeInteger(pre) || !Number.isSafeInteger(post)) throw new Error("SOL metadata is outside safe integer range");
    receipt.solDeltas[wallet] = (BigInt(post!) - BigInt(pre!)).toString();
  }
  return receipt;
}
