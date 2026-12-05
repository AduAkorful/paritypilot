"use client";

import { useEffect, useRef, useState } from "react";
import { useAppWallet } from "@/components/providers";
import { backendUrl } from "@/lib/backend";
import { useLoad, type Load, type LoadOptions } from "@/lib/load";
import { loadSample, useSampleMode } from "@/lib/sample-mode";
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

export type PurposeGate = "no_backend" | "no_wallet" | "wrong_network" | "network_refused" | "needs_signature";

/**
 * Keep `key` stable for the data being shown (wallet, page cursor). Pass a changing `refresh` counter to reload
 * that data in the background without blanking it.
 */
export function usePurpose<T>(purpose: Purpose, key: string | null, load: (session: SignedSession) => Promise<T>, refresh = 0, options?: LoadOptions): {
  state: Load<T>;
  signIn: () => void;
  message: string | null;
  gate: PurposeGate | null;
} {
  const wallet = useAppWallet();
  const sessionRef = useRef(wallet.session);
  useEffect(() => {
    sessionRef.current = wallet.session;
  });
  const [armed, setArmed] = useState<typeof wallet.session>(null);
  const configured = backendUrl();
  const session = wallet.session;
  // Development preview only: made-up records stand in for the signed read, so no wallet is needed.
  const sample = useSampleMode() && purpose !== "operator";
  const ready = sample || (session?.connectionState === "connected" && configured.ok && !wallet.networkRefusal &&
    (purpose !== "operator" || session.kind === "guest" || armed === session));
  const state = useLoad(!ready || key === null ? null : sample ? `sample:${purpose}:${key}` : `${purpose}:${session?.kind}:${session?.publicKey}:${key}`, (signal) => {
    if (sample) return loadSample<T>(purpose, key ?? "");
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
  }, refresh, undefined, options);
  const gate: PurposeGate | null = ready || key === null ? null : wallet.networkRefusal ? "network_refused" : !configured.ok ? "no_backend" :
    !session ? "no_wallet" : session.connectionState === "wrong_network" ? "wrong_network" : "needs_signature";
  const messages: Record<PurposeGate, string> = {
    network_refused: wallet.networkRefusal ?? "This app only works on Solana Devnet.",
    no_backend: configured.ok ? "The app server is unavailable." : configured.reason,
    no_wallet: "Connect a wallet to see this.",
    wrong_network: "Switch your wallet to Solana Devnet.",
    needs_signature: "Operator access needs your signature.",
  };
  return {
    state, signIn: () => { if (purpose === "operator") setArmed(session); },
    message: gate ? messages[gate] : null,
    gate,
  };
}
