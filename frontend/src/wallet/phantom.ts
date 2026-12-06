import type { Transaction } from "@solana/web3.js";

export type BrowserWalletProvider = {
  publicKey: { toBase58(): string } | null;
  connect(options?: { onlyIfTrusted?: boolean }): Promise<{ publicKey: { toBase58(): string } }>;
  disconnect(): Promise<void>;
  signTransaction?(transaction: Transaction): Promise<Transaction>;
  /** Signs several transactions in one wallet prompt, returned in the order they were given. */
  signAllTransactions?(transactions: Transaction[]): Promise<Transaction[]>;
  signMessage?(message: Uint8Array, display?: "utf8"): Promise<{ signature: Uint8Array }>;
  on?(event: "accountChanged" | "disconnect", handler: (publicKey: { toBase58(): string } | null) => void): void;
  removeListener?(event: "accountChanged" | "disconnect", handler: (publicKey: { toBase58(): string } | null) => void): void;
  supportsDevnet?(): boolean;
  subscribe?(listener: () => void): () => void;
};

export type PhantomProvider = BrowserWalletProvider & { isPhantom: true };

type PhantomScope = {
  phantom?: { solana?: Partial<PhantomProvider> };
  solana?: Partial<PhantomProvider>;
};

export function readPhantom(scope: unknown): PhantomProvider | null {
  if (typeof scope !== "object" || scope === null) return null;
  const root = scope as PhantomScope;
  const provider = root.phantom?.solana ?? root.solana;
  if (!provider || provider.isPhantom !== true || typeof provider.connect !== "function") return null;
  return provider as PhantomProvider;
}

export function describeConnectError(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  if (/reject/i.test(message)) return "The wallet request was rejected.";
  return "The wallet could not connect.";
}
