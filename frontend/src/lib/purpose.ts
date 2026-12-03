"use client";

import { useEffect, useRef, useState } from "react";
import { useAppWallet } from "@/components/providers";
import { backendUrl } from "@/lib/backend";
import { useLoad, type Load } from "@/lib/load";
import type { WalletView } from "@/wallet/use-wallet";

export type SignedSession = {
  backend: string;
  browser?: boolean;
  wallet: string;
  signal: AbortSignal;
  isCurrent: () => boolean;
  sign: (message: string) => Promise<Uint8Array>;
};

type Purpose = "portfolio" | "baskets" | "settlement" | "notifications" | "alerts" | "operator";

const signer: Record<Purpose, (wallet: WalletView) => WalletView["signReadMessage"]> = {
  portfolio: (wallet) => wallet.signReadMessage,
  baskets: (wallet) => wallet.signBasketMessage,
  settlement: (wallet) => wallet.signSettlementMessage,
  notifications: (wallet) => wallet.signNotificationMessage,
  alerts: (wallet) => wallet.signAlertSettingsMessage,
  operator: (wallet) => wallet.signOperatorMessage,
};

export function usePurpose<T>(purpose: Purpose, key: string | null, load: (session: SignedSession) => Promise<T>): {
  state: Load<T>;
  signIn: () => void;
  message: string | null;
} {
  const wallet = useAppWallet();
  const sessionRef = useRef(wallet.session);
  useEffect(() => {
    sessionRef.current = wallet.session;
  });
  const [armed, setArmed] = useState<typeof wallet.session>(null);
  const configured = backendUrl();
  const session = wallet.session;
  const ready = session?.connectionState === "connected" && configured.ok && !wallet.networkRefusal &&
    (purpose !== "operator" || session.kind === "guest" || armed === session);
  const state = useLoad(!ready || key === null ? null : `${purpose}:${session?.kind}:${session?.publicKey}:${key}`, (signal) => {
    if (!configured.ok || !session) return Promise.reject(new Error(configured.ok ? "Connect a wallet." : configured.reason));
    const publicKey = session.publicKey;
    const kind = session.kind;
    return load({
      backend: configured.origin,
      browser: kind !== "guest" && purpose !== "operator",
      wallet: publicKey,
      signal,
      isCurrent: () => sessionRef.current === session,
      sign: signer[purpose](wallet),
    });
  });
  const message = wallet.networkRefusal ?? (!configured.ok ? configured.reason : !session ? "A key comes first." :
    session.connectionState === "wrong_network" ? "Switch your wallet to Solana Devnet." : !ready ? "Operator access needs your signature." : null);
  return {
    state, signIn: () => { if (purpose === "operator") setArmed(session); },
    message: ready || key === null ? null : message,
  };
}
