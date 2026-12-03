"use client";

import { WalletDialogButton } from "@/components/wallet-dialog";
import { useAppWallet } from "@/components/providers";

export function SessionChip() {
  const { session } = useAppWallet();
  return (
    <WalletDialogButton className="rounded-full border border-line px-3 py-2 text-xs text-ink hover:border-rule">
      {session?.connectionState === "wrong_network" ? "Switch to Devnet" : session ? `${session.kind === "guest" ? "Guest" : session.walletName ?? "Wallet"} · ${session.publicKey.slice(0, 4)}…${session.publicKey.slice(-4)}` : "Connect wallet"}
    </WalletDialogButton>
  );
}
