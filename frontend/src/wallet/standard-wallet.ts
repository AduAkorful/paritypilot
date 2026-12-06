import { PublicKey, Transaction } from "@solana/web3.js";
import { SOLANA_DEVNET_CHAIN } from "@solana/wallet-standard-chains";
import type { SolanaSignMessageFeature, SolanaSignTransactionFeature } from "@solana/wallet-standard-features";
import { getWallets } from "@wallet-standard/app";
import type { Wallet, WalletAccount } from "@wallet-standard/base";
import type { StandardConnectFeature, StandardDisconnectFeature, StandardEventsFeature } from "@wallet-standard/features";
import { readPhantom, type BrowserWalletProvider } from "./phantom";
import type { ActiveWallet } from "./guest";

export type WalletOption = { id: Exclude<ActiveWallet, "guest">; name: string; icon?: Wallet["icon"] };
const SIGN_MESSAGE = "solana:signMessage";
const SIGN_TRANSACTION = "solana:signTransaction";
const SWITCH_TO_DEVNET = "Switch your wallet to Solana Devnet, then try again.";

type CompatibleWallet = Wallet & { features: StandardConnectFeature & StandardEventsFeature &
  SolanaSignTransactionFeature & Partial<SolanaSignMessageFeature & StandardDisconnectFeature> };

function compatible(wallet: Wallet): wallet is CompatibleWallet {
  const features = wallet.features as Partial<CompatibleWallet["features"]>;
  return wallet.chains.some(chain => chain.startsWith("solana:")) &&
    typeof features["standard:connect"]?.connect === "function" && typeof features["standard:events"]?.on === "function" &&
    typeof features[SIGN_TRANSACTION]?.signTransaction === "function" &&
    features[SIGN_TRANSACTION].supportedTransactionVersions.includes("legacy");
}

export function installedWalletOptions(): WalletOption[] {
  const options = new Map<string, WalletOption>();
  for (const wallet of getWallets().get().filter(compatible)) {
    options.set(wallet.name.trim().toLowerCase(), { id: `standard:${wallet.name}`, name: wallet.name, icon: wallet.icon });
  }
  if (!options.has("phantom") && readPhantom(window)) options.set("phantom", { id: "phantom", name: "Phantom" });
  // Phantom and Solflare are listed first by name when present; other Wallet Standard wallets follow alphabetically.
  const preferred = ["phantom", "solflare"];
  const rank = (option: WalletOption) => { const index = preferred.indexOf(option.name.trim().toLowerCase()); return index < 0 ? preferred.length : index; };
  return [...options.values()].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

export function resolveInstalledWallet(id: WalletOption["id"]): BrowserWalletProvider | null {
  if (id === "phantom") return readPhantom(window);
  const wallet = getWallets().get().find(wallet => wallet.name === id.slice("standard:".length) && compatible(wallet));
  return wallet && compatible(wallet) ? standardWalletProvider(wallet) : null;
}

/** Sign through the wallet; ParityPilot holds the exact-message verification and Devnet submission. */
export function standardWalletProvider(wallet: CompatibleWallet): BrowserWalletProvider {
  let active: WalletAccount | undefined;
  let chains = wallet.chains;
  const addresses = (account: WalletAccount | undefined) => account ? { toBase58: () => account.address } : null;
  function select(accounts: readonly WalletAccount[]) {
    const usable = accounts.filter(account => {
      try {
        const key = new PublicKey(account.publicKey);
        return key.toBase58() === account.address && PublicKey.isOnCurve(key.toBytes()) &&
          account.chains.some(chain => chain.startsWith("solana:")) && account.features.includes(SIGN_TRANSACTION);
      } catch { return false; }
    });
    return usable.find(account => account.address === active?.address) ?? usable[0];
  }

  const supportsDevnet = () => chains.includes(SOLANA_DEVNET_CHAIN) && active?.chains.includes(SOLANA_DEVNET_CHAIN) === true;
  function devnetAccount() {
    if (!active || !supportsDevnet()) throw new Error(SWITCH_TO_DEVNET);
    return active;
  }
  return {
    get publicKey() { return addresses(active); },
    supportsDevnet,
    async connect(options) {
      const { accounts } = await wallet.features["standard:connect"].connect({ silent: options?.onlyIfTrusted ?? false });
      chains = wallet.chains;
      active = select(accounts);
      const publicKey = addresses(active);
      if (!publicKey) throw new Error("Select a Solana account that supports transaction signing.");
      return { publicKey };
    },
    async disconnect() {
      active = undefined;
      await wallet.features["standard:disconnect"]?.disconnect();
    },
    subscribe(listener) {
      return wallet.features["standard:events"].on("change", change => {
        if (change.chains) chains = change.chains;
        if (change.accounts) active = select(change.accounts);
        listener();
      });
    },
    async signMessage(message) {
      const account = devnetAccount();
      const feature = wallet.features[SIGN_MESSAGE];
      if (!feature || !account.features.includes(SIGN_MESSAGE)) throw new Error("This wallet cannot sign operator messages.");
      const [result] = await feature.signMessage({ account, message });
      if (!result || result.signedMessage.length !== message.length || !result.signedMessage.every((value, i) => value === message[i])) {
        throw new Error("Wallet returned a different signed message.");
      }
      return { signature: Uint8Array.from(result.signature) };
    },
    async signTransaction(transaction) {
      const [result] = await wallet.features[SIGN_TRANSACTION].signTransaction({ account: devnetAccount(), chain: SOLANA_DEVNET_CHAIN,
        transaction: transaction.serialize({ requireAllSignatures: false, verifySignatures: false }) });
      if (!result) throw new Error("Wallet did not return a signed transaction.");
      return Transaction.from(result.signedTransaction);
    },
    // The Wallet Standard takes several inputs in one call, which a wallet shows as one approval.
    async signAllTransactions(transactions) {
      const account = devnetAccount();
      const results = await wallet.features[SIGN_TRANSACTION].signTransaction(...transactions.map(transaction => ({
        account, chain: SOLANA_DEVNET_CHAIN as typeof SOLANA_DEVNET_CHAIN, transaction: transaction.serialize({ requireAllSignatures: false, verifySignatures: false }),
      })));
      if (results.length !== transactions.length) throw new Error("Wallet did not return every signed transaction.");
      return results.map(result => Transaction.from(result.signedTransaction));
    },
  };
}
