import type { MarketAccount, PmAmmClient } from "@pm-amm/sdk";
import { supportedOutcomeCount, type ObservedHolding } from "@paritypilot/domain";
import type { PublicKey } from "@solana/web3.js";
import type { NetworkConfig } from "./network.js";
import { observeProofBalances } from "./proof-read.js";

/** Every outcome's token total and its validated market at one finalized bank. */
export async function readBasketNoBalances(input: {
  client: PmAmmClient; network: NetworkConfig; wallet: PublicKey; markets: PublicKey[]; strategy?: "yes" | "no";
}): Promise<ObservedHolding[]> {
  const { client, network, wallet, markets } = input;
  if (!supportedOutcomeCount(markets.length) || new Set(markets.map(String)).size !== markets.length ||
      client.programId.toBase58() !== network.programId || client.collateralMint.toBase58() !== network.collateralMint) {
    throw new Error("Invalid basket balance identity.");
  }
  const mints = markets.map(market => input.strategy === "yes" ? client.yesMint(market) : client.noMint(market));
  const observed = await observeProofBalances(client.connection, network, {
    wallets: [wallet.toBase58()], mints: [network.collateralMint, ...mints.map(String)],
    requiredMints: mints.map(String), tokenAccounts: [], stateAccounts: markets.map(String),
  }, "finalized");
  const walletState = observed.wallets[wallet.toBase58()]!;
  return markets.map((market, index) => {
    const state = observed.states[market.toBase58()], mint = mints[index]!;
    if (!state) throw new Error("A basket market is missing.");
    const account = client.program.coder.accounts.decode("market", Buffer.from(state.data, "base64")) as MarketAccount;
    if (!account.noMint.equals(client.noMint(market)) || !account.yesMint.equals(client.yesMint(market)) || !account.collateralMint.equals(client.collateralMint)) {
      throw new Error("A basket market changed token identities.");
    }
    return {
      mint: mint.toBase58(), slot: observed.slot,
      quantity: { amount: BigInt(walletState.tokens[mint.toBase58()]!), decimals: 6, symbol: "OUTCOME" },
    };
  });
}
