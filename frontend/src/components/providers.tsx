"use client";

import { createContext, useContext } from "react";
import { useWallet, type WalletView } from "@/wallet/use-wallet";

const WalletContext = createContext<WalletView | null>(null);

export function AppProviders({ children }: { children: React.ReactNode }) {
  const wallet = useWallet();
  return <WalletContext.Provider value={wallet}>{children}</WalletContext.Provider>;
}

export function useAppWallet(): WalletView {
  const wallet = useContext(WalletContext);
  if (!wallet) throw new Error("Wallet provider is missing.");
  return wallet;
}
