"use client";

import { WalletDialogButton } from "@/components/wallet-dialog";
import { useAppWallet } from "@/components/providers";

export function SessionChip() {
  const { session } = useAppWallet();
  if (session?.connectionState === "wrong_network") return <WalletDialogButton className="wallet">Switch to Devnet</WalletDialogButton>;
  if (!session) return <WalletDialogButton className="wallet">Connect wallet</WalletDialogButton>;
  return (
    <WalletDialogButton className="wallet on">
      {session.kind === "guest" ? "Guest" : session.walletName ?? "Wallet"}
      <span className="num">{session.publicKey.slice(0, 4)}…{session.publicKey.slice(-4)}</span>
    </WalletDialogButton>
  );
}
