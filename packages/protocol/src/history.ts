import type { PmAmmClient } from "@pm-amm/sdk";
import { PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { readWalletOutcomeBalances } from "./receipt.js";
import type { NetworkConfig } from "./network.js";

export type HistoryProgress = { before: Record<string, string>; exhausted: string[]; recentIndex: number };
export const emptyHistoryProgress = (): HistoryProgress => ({ before: {}, exhausted: [], recentIndex: 0 });
export async function readWalletHistoryPage(input: { client: PmAmmClient; network: NetworkConfig; wallet: PublicKey; market: PublicKey; mode: "older" | "recent"; state: HistoryProgress }) {
  const { client, network, wallet, market, state } = input;
  const observations = await readWalletOutcomeBalances({ client, network, wallet, market });
  const known = [wallet, getAssociatedTokenAddressSync(client.collateralMint, wallet), getAssociatedTokenAddressSync(client.yesMint(market), wallet), getAssociatedTokenAddressSync(client.noMint(market), wallet)].map(key => key.toBase58());
  const all = [...new Set([...known, ...observations.flatMap(o => o.accounts).sort()])];
  const sources = all.slice(0, 16);
  const source = input.mode === "recent" ? sources[state.recentIndex % sources.length] : sources.find(s => !state.exhausted.includes(s));
  const next: HistoryProgress = { before: { ...state.before }, exhausted: [...state.exhausted], recentIndex: state.recentIndex };
  if (!source) return { signatures: [], observations, source: null, state: next, sourcesTruncated: all.length > sources.length, knownSourcesExhausted: true };
  const page = await client.connection.getSignaturesForAddress(new PublicKey(source), { limit: 5, ...(input.mode === "older" && state.before[source] ? { before: state.before[source] } : {}) }, "finalized");
  if (input.mode === "older") {
    if (page.length < 5) next.exhausted.push(source);
    if (page.length) next.before[source] = page.at(-1)!.signature;
  } else { next.recentIndex = (state.recentIndex + 1) % sources.length; }
  return { signatures: page.map(row => row.signature), observations, source, state: next, sourcesTruncated: all.length > sources.length, knownSourcesExhausted: sources.every(s => next.exhausted.includes(s)) };
}
