import type { WalletSession } from "@paritypilot/domain/wallet";
import { assertDevnetSendAllowed, type NetworkConfig } from "@paritypilot/protocol/network";
import type { Transaction } from "@solana/web3.js";
import { backendOrigin } from "../backend-origin";
import type { BrowserWalletProvider } from "./phantom";
import { signGuestLegacy, signGuestLegacyBatch, signBrowserLegacy, signBrowserLegacyBatch } from "./transaction-signing";

type ExecutionBinding = {
  session: WalletSession;
  currentSession: () => WalletSession | null;
  guestSecret: () => Uint8Array | null;
  browserProvider: () => BrowserWalletProvider | null;
  backend: string;
  hosted?: boolean;
  signal: AbortSignal;
  network: NetworkConfig;
  readGenesisHash: () => Promise<string>;
  signPurpose: (message: string, purpose: "baskets" | "claims", expected: WalletSession) => Promise<Uint8Array>;
};

/** Wallet capabilities for the loopback devnet proof, tied to one connected session. */
export function bindWalletExecution(input: ExecutionBinding) {
  const backend = backendOrigin(input.backend);
  if (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(backend).hostname) && !(input.hosted && new URL(backend).protocol === "https:")) {
    throw new Error("Devnet trade and claim signing requires a loopback backend.");
  }
  assertDevnetSendAllowed(input.network);
  const { session, signal } = input;
  const wallet = session.publicKey;
  const isCurrent = () => {
    if (signal.aborted || session.connectionState !== "connected" || session.cluster !== "devnet" || input.currentSession() !== session) return false;
    if (session.kind === "guest") return true;
    const provider = input.browserProvider();
    return provider?.publicKey?.toBase58() === wallet && provider.supportsDevnet?.() !== false;
  };

  function assertCurrent() {
    if (!isCurrent()) throw new Error("Wallet session changed during execution authorization.");
  }
  assertCurrent();

  const purposeSession = (purpose: "baskets" | "claims") => ({
    wallet, backend, signal, isCurrent, browser: session.kind !== "guest",
    sign: async (message: string) => {
      assertCurrent();
      const signature = await input.signPurpose(message, purpose, session);
      assertCurrent();
      return signature;
    },
  });

  return {
    isCurrent,
    basket: purposeSession("baskets"),
    claims: purposeSession("claims"),
    signTransaction: async (transaction: Transaction, preparationIsCurrent?: () => boolean) => {
      const canSign = () => isCurrent() && preparationIsCurrent?.() !== false;
      const assertCanSign = () => {
        if (!canSign()) throw new Error("Wallet session changed or preparation expired.");
      };
      assertCanSign();
      const genesisHash = await input.readGenesisHash();
      assertDevnetSendAllowed({ ...input.network, genesisHash });
      assertCanSign();
      const request = { transaction, wallet, isCurrent: canSign };
      if (session.kind === "guest") {
        const secret = input.guestSecret();
        if (!secret) throw new Error("Guest wallet is unavailable.");
        return signGuestLegacy(request, secret);
      }
      const provider = input.browserProvider();
      if (!provider) throw new Error("The connected wallet is unavailable.");
      return signBrowserLegacy(request, provider);
    },
    /** Signs several transactions with one wallet approval. Check `canSignBatch` before offering it. */
    signTransactions: async (transactions: Transaction[], preparationIsCurrent?: () => boolean) => {
      const canSign = () => isCurrent() && preparationIsCurrent?.() !== false;
      const assertCanSign = () => {
        if (!canSign()) throw new Error("Wallet session changed or preparation expired.");
      };
      assertCanSign();
      const genesisHash = await input.readGenesisHash();
      assertDevnetSendAllowed({ ...input.network, genesisHash });
      assertCanSign();
      const requests = transactions.map(transaction => ({ transaction, wallet, isCurrent: canSign }));
      if (session.kind === "guest") {
        const secret = input.guestSecret();
        if (!secret) throw new Error("Guest wallet is unavailable.");
        return signGuestLegacyBatch(requests, secret);
      }
      const provider = input.browserProvider();
      if (!provider) throw new Error("The connected wallet is unavailable.");
      return signBrowserLegacyBatch(requests, provider);
    },
    canSignBatch: () => session.kind === "guest" || typeof input.browserProvider()?.signAllTransactions === "function",
  };
}
