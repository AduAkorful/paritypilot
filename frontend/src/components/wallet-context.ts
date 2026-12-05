"use client";

import { createContext, useContext } from "react";
import type { WalletView } from "@/wallet/use-wallet";

export const WalletContext = createContext<WalletView | null>(null);

export function useAppWallet(): WalletView {
  const wallet = useContext(WalletContext);
  if (!wallet) throw new Error("Wallet provider is missing.");
  return wallet;
}
