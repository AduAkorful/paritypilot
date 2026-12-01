"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  canRequestFunds,
  formatLamports,
  formatMusdcMicro,
  pendingAfterWalletChange,
  toPublicSession,
  type PendingWalletAction,
  type SeparatedBalances,
  type WalletSession,
} from "@paritypilot/domain/wallet";
import { Connection, PublicKey } from "@solana/web3.js";
import { DEVNET_MUSDC_MINT, PREDICT_PROGRAM_ID, assertDevnetSendAllowed, type NetworkConfig } from "@paritypilot/protocol/network";
import { readOwnerBalances } from "@paritypilot/protocol/balances";
import {
  createGuestIdentity,
  forgetGuest,
  loadGuest,
  readActiveWallet,
  rememberActiveWallet,
  saveGuest,
  type GuestStore,
} from "./guest";
import { fundingAllowed, requestGuestFunds, type FaucetReport } from "./funding";
import { ALERT_PREFERENCE_AUTH_PREFIX } from "@paritypilot/domain/wallet-alert-preferences";
import { NOTIFICATION_AUTH_PREFIX } from "@paritypilot/domain/wallet-notifications";
import { CLAIM_AUTH_PREFIX, SETTLEMENT_AUTH_PREFIX } from "@paritypilot/domain/wallet-settlement";
import { BASKET_AUTH_PREFIX } from "@paritypilot/domain/wallet-basket";
import { signGuestRead, signGuestBasket, signGuestSettlement, signGuestClaim, signGuestNotifications, signGuestAlertPreferences, signGuestOperator } from "./read-auth";
import { bindWalletExecution } from "./execution-authorization";
import { describeConnectError, readPhantom, type PhantomProvider } from "./phantom";

export type WalletView = {
  networkRefusal: string | null;
  session: WalletSession | null;
  balances: SeparatedBalances | null;
  balanceError: string | null;
  funding: FaucetReport | null;
  fundingInFlight: boolean;
  fundingAllowed: boolean;
  fundingRetryIn: number;
  status: string | null;
  pendingCount: number;
  phantomAvailable: boolean;
  createGuest: () => Promise<void>;
  connectPhantom: () => Promise<void>;
  requestFunds: () => Promise<void>;
  refreshBalances: () => Promise<void>;
  forget: () => Promise<void>;
  signReadMessage: (message: string) => Promise<Uint8Array>;
  signBasketMessage: (message: string) => Promise<Uint8Array>;
  signSettlementMessage: (message: string) => Promise<Uint8Array>;
  signNotificationMessage: (message: string) => Promise<Uint8Array>;
  signAlertSettingsMessage: (message: string) => Promise<Uint8Array>;
  signOperatorMessage: (message: string) => Promise<Uint8Array>;
  executionAuthorization: (session: WalletSession, backend: string, signal: AbortSignal) => ReturnType<typeof bindWalletExecution>;
};

const walletMessagePurposes = {
  portfolio: { prefix: "ParityPilot wallet read authorization v1\nPurpose: Read portfolio and activity only\n", sign: signGuestRead },
  baskets: { prefix: BASKET_AUTH_PREFIX, sign: signGuestBasket },
  settlement: { prefix: SETTLEMENT_AUTH_PREFIX, sign: signGuestSettlement },
  claims: { prefix: CLAIM_AUTH_PREFIX, sign: signGuestClaim },
  notifications: { prefix: NOTIFICATION_AUTH_PREFIX, sign: signGuestNotifications },
  "alert-settings": { prefix: ALERT_PREFERENCE_AUTH_PREFIX, sign: signGuestAlertPreferences },
};

function browserStore(): GuestStore {
  return localStorage;
}

function publicNetwork(): NetworkConfig {
  return {
    cluster: process.env.NEXT_PUBLIC_SOLANA_CLUSTER ?? "devnet",
    rpcUrl: process.env.NEXT_PUBLIC_SOLANA_RPC_URL ?? "https://api.devnet.solana.com",
    programId: process.env.NEXT_PUBLIC_PREDICT_PROGRAM_ID ?? PREDICT_PROGRAM_ID,
    collateralMint: process.env.NEXT_PUBLIC_PREDICT_COLLATERAL_MINT ?? DEVNET_MUSDC_MINT,
  };
}

export function useWallet(): WalletView {
  const network = publicNetwork();
  let networkRefusal: string | null = null;
  try {
    assertDevnetSendAllowed(network);
  } catch (error) {
    networkRefusal = error instanceof Error ? error.message : "This screen is locked to devnet.";
  }

  const sessionRef = useRef<WalletSession | null>(null);
  const secretRef = useRef<Uint8Array | null>(null);
  const phantomRef = useRef<PhantomProvider | null>(null);
  const busyRef = useRef(false);
  const [session, setSession] = useState<WalletSession | null>(null);
  const [pending, setPending] = useState<PendingWalletAction[]>([]);
  const [balances, setBalances] = useState<SeparatedBalances | null>(null);
  const [balanceError, setBalanceError] = useState<string | null>(null);
  const [funding, setFunding] = useState<FaucetReport | null>(null);
  const [fundingInFlight, setFundingInFlight] = useState(false);
  const [retryAfterUnix, setRetryAfterUnix] = useState<number | null>(null);
  const [nowUnix, setNowUnix] = useState(0);
  const [status, setStatus] = useState<string | null>(null);
  const [phantomAvailable, setPhantomAvailable] = useState(false);

  const adopt = useCallback((next: WalletSession | null) => {
    const previous = sessionRef.current;
    sessionRef.current = next;
    setBalances(null);
    setBalanceError(null);
    setPending(actions => pendingAfterWalletChange(previous, next, actions));
    setSession(next);
  }, []);

  const readBalances = useCallback(
    async (publicKey: string) => {
      if (networkRefusal || !network.rpcUrl) return;
      setBalanceError(null);
      try {
        const connection = new Connection(network.rpcUrl, "confirmed");
        const read = await readOwnerBalances(connection, new PublicKey(publicKey), new PublicKey(network.collateralMint));
        if (sessionRef.current?.publicKey === publicKey) setBalances(read);
      } catch {
        if (sessionRef.current?.publicKey === publicKey) setBalanceError("Devnet balances could not be read.");
      }
    },
    [network.collateralMint, network.rpcUrl, networkRefusal],
  );

  const refreshBalances = useCallback(async () => {
    if (!session) return;
    await readBalances(session.publicKey);
  }, [readBalances, session]);

  const requestFunds = useCallback(async () => {
    if (!session || session.kind !== "guest" || networkRefusal || busyRef.current) return;
    const now = Math.floor(Date.now() / 1000);
    setNowUnix(now);
    if (!fundingAllowed({ inFlight: fundingInFlight, retryAfterUnix, nowUnix: now })) return;
    busyRef.current = true;
    setFundingInFlight(true);
    try {
      const report = await requestGuestFunds(session.publicKey);
      setFunding(report);
      if (report.retryAfterSeconds !== null) setRetryAfterUnix(now + report.retryAfterSeconds);
    } finally {
      busyRef.current = false;
      setFundingInFlight(false);
    }
    await refreshBalances();
  }, [fundingInFlight, networkRefusal, refreshBalances, retryAfterUnix, session]);

  const createGuest = useCallback(async () => {
    if (networkRefusal || busyRef.current) return;
    busyRef.current = true;
    setFundingInFlight(true);
    try {
      const identity = createGuestIdentity();
      saveGuest(browserStore(), identity);
      phantomRef.current = null;
      secretRef.current = identity.secretKey;
      adopt(toPublicSession(identity.publicKey, "guest"));
      setStatus(null);
      const report = await requestGuestFunds(identity.publicKey);
      setFunding(report);
      if (report.retryAfterSeconds !== null) {
        setRetryAfterUnix(Math.floor(Date.now() / 1000) + report.retryAfterSeconds);
      }
      setNowUnix(Math.floor(Date.now() / 1000));
      await readBalances(identity.publicKey);
    } finally {
      busyRef.current = false;
      setFundingInFlight(false);
    }
  }, [adopt, networkRefusal, readBalances]);

  const connectPhantom = useCallback(async () => {
    if (networkRefusal) return;
    const provider = readPhantom(window);
    if (!provider) {
      setPhantomAvailable(false);
      setStatus("Phantom is not available in this browser.");
      return;
    }
    const previous = sessionRef.current;
    try {
      const connected = await provider.connect();
      if (sessionRef.current !== previous) return;
      phantomRef.current = provider;
      secretRef.current = null;
      rememberActiveWallet(browserStore(), "phantom");
      adopt(toPublicSession(connected.publicKey.toBase58(), "phantom"));
      setStatus(null);
    } catch (error) {
      setStatus(describeConnectError(error));
    }
  }, [adopt, networkRefusal]);

  const signPurposeMessage = useCallback(async (message: string, purpose: keyof typeof walletMessagePurposes, expected?: WalletSession) => {
    const current = sessionRef.current;
    const { prefix, sign } = walletMessagePurposes[purpose];
    if (!current || (expected !== undefined && current !== expected) || networkRefusal ||
        !message.startsWith(prefix) || !message.includes(`\nWallet: ${current.publicKey}\n`)) {
      throw new Error("Connect the wallet again before verifying ownership.");
    }
    let signature: Uint8Array;
    if (current.kind === "guest") {
      if (!secretRef.current) throw new Error("Guest wallet is unavailable.");
      signature = await sign(secretRef.current, message);
    } else {
      const provider = phantomRef.current;
      if (!provider?.signMessage || provider.publicKey?.toBase58() !== current.publicKey) throw new Error("This wallet cannot sign a read message.");
      signature = (await provider.signMessage(new TextEncoder().encode(message), "utf8")).signature;
      if (provider.publicKey?.toBase58() !== current.publicKey) throw new Error("Wallet changed during verification.");
    }
    if (sessionRef.current !== current || signature.length !== 64) throw new Error("Wallet changed during verification.");
    return signature;
  }, [networkRefusal]);

  const signReadMessage = useCallback((message: string) => signPurposeMessage(message, "portfolio"), [signPurposeMessage]);
  const signBasketMessage = useCallback((message: string) => signPurposeMessage(message, "baskets"), [signPurposeMessage]);

  const signSettlementMessage = useCallback((message: string) => signPurposeMessage(message, "settlement"), [signPurposeMessage]);

  const signNotificationMessage = useCallback((message: string) => signPurposeMessage(message, "notifications"), [signPurposeMessage]);
  const signAlertSettingsMessage = useCallback((message: string) => signPurposeMessage(message, "alert-settings"), [signPurposeMessage]);

  const signOperatorMessage = useCallback(async (message: string) => {
    const current = sessionRef.current;
    const prefix = "ParityPilot operator authorization v1\n";
    if (!current || networkRefusal || !message.startsWith(prefix) || !message.includes(`\nOperator: ${current.publicKey}\n`)) {
      throw new Error("Connect the operator wallet again before signing.");
    }
    let signature: Uint8Array;
    if (current.kind === "guest") {
      if (!secretRef.current) throw new Error("Guest wallet is unavailable.");
      signature = await signGuestOperator(secretRef.current, message);
    } else {
      const provider = phantomRef.current;
      if (!provider?.signMessage || provider.publicKey?.toBase58() !== current.publicKey) throw new Error("This wallet cannot sign an operator message.");
      signature = (await provider.signMessage(new TextEncoder().encode(message), "utf8")).signature;
      if (provider.publicKey?.toBase58() !== current.publicKey) throw new Error("Wallet changed during verification.");
    }
    if (sessionRef.current !== current || signature.length !== 64) throw new Error("Wallet changed during verification.");
    return signature;
  }, [networkRefusal]);

  const executionAuthorization = useCallback((expected: WalletSession, backend: string, signal: AbortSignal) =>
    bindWalletExecution({
      session: expected, backend, signal, hosted: process.env.NEXT_PUBLIC_HOSTED_DEVNET_EXECUTION === "1",
      network: { cluster: network.cluster, rpcUrl: network.rpcUrl, programId: network.programId, collateralMint: network.collateralMint },
      currentSession: () => sessionRef.current,
      guestSecret: () => secretRef.current,
      phantomProvider: () => phantomRef.current,
      readGenesisHash: () => new Connection(network.rpcUrl, "confirmed").getGenesisHash(),
      signPurpose: signPurposeMessage,
    }), [network.cluster, network.rpcUrl, network.programId, network.collateralMint, signPurposeMessage]);

  const forget = useCallback(async () => {
    const current = sessionRef.current, provider = phantomRef.current;
    if (current?.kind === "guest") forgetGuest(browserStore());
    if (current?.kind === "phantom") browserStore().removeItem("paritypilot.wallet.active");
    secretRef.current = null;
    phantomRef.current = null;
    adopt(null);
    setFunding(null);
    setStatus(null);
    if (current?.kind === "phantom") await provider?.disconnect().catch(() => undefined);
  }, [adopt]);

  useEffect(() => {
    if (retryAfterUnix === null) return;
    const delay = Math.max(0, retryAfterUnix * 1000 - Date.now());
    const timer = setTimeout(() => setNowUnix(Math.floor(Date.now() / 1000)), delay);
    return () => clearTimeout(timer);
  }, [retryAfterUnix]);

  useEffect(() => {
    let cancelled = false;
    const previous = sessionRef.current;
    const canRestore = () => !cancelled && sessionRef.current === previous;

    async function restore() {
      if (!canRestore()) return;
      const provider = readPhantom(window);
      setPhantomAvailable(provider !== null);
      if (networkRefusal) return;
      const store = browserStore();
      const active = readActiveWallet(store);
      if (active === "guest") {
        const loaded = loadGuest(store);
        if (!loaded) return;
        secretRef.current = loaded.secretKey;
        adopt(toPublicSession(loaded.publicKey, "guest"));
      }
      if (active !== "phantom") return;
      try {
        const connected = await provider?.connect({ onlyIfTrusted: true });
        if (!canRestore()) return;
        if (connected && provider) {
          phantomRef.current = provider;
          adopt(toPublicSession(connected.publicKey.toBase58(), "phantom"));
        } else {
          setStatus("Phantom did not reconnect. Connect again to continue.");
        }
      } catch {
        if (canRestore()) setStatus("Phantom did not reconnect. Connect again to continue.");
      }
    }

    queueMicrotask(() => { void restore(); });
    return () => { cancelled = true; };
  }, [adopt, networkRefusal]);

  useEffect(() => {
    const provider = phantomRef.current;
    if (!provider?.on || session?.kind !== "phantom") return;
    const providerIsActive = () => phantomRef.current === provider && sessionRef.current?.kind === "phantom";
    const onAccount = (publicKey: { toBase58(): string } | null) => {
      if (!providerIsActive()) return;
      if (!publicKey) {
        secretRef.current = null;
        phantomRef.current = null;
        adopt(null);
        setStatus("Phantom disconnected.");
        return;
      }
      adopt(toPublicSession(publicKey.toBase58(), "phantom"));
    };
    const onDisconnect = () => { if (!providerIsActive()) return; secretRef.current = null; phantomRef.current = null; adopt(null); setStatus("Phantom disconnected."); };
    provider.on("accountChanged", onAccount);
    provider.on("disconnect", onDisconnect);
    return () => { provider.removeListener?.("accountChanged", onAccount); provider.removeListener?.("disconnect", onDisconnect); };
  }, [adopt, session]);

  useEffect(() => {
    const refresh = () => setPhantomAvailable(readPhantom(window) !== null);
    window.addEventListener("focus", refresh);
    window.addEventListener("pageshow", refresh);
    return () => { window.removeEventListener("focus", refresh); window.removeEventListener("pageshow", refresh); };
  }, []);

  useEffect(() => {
    if (!session) return;
    // A newly selected wallet must fetch its own balance immediately.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refreshBalances();
  }, [refreshBalances, session]);

  useEffect(() => {
    const changed = (event: StorageEvent) => {
      if (["paritypilot.wallet.active", "paritypilot.guest.v1", null].includes(event.key)) { secretRef.current = null; phantomRef.current = null; adopt(null); }
    };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, [adopt]);

  return {
    signReadMessage,
    signBasketMessage,
    signSettlementMessage,
    signNotificationMessage,
    signAlertSettingsMessage,
    signOperatorMessage,
    executionAuthorization,
    networkRefusal,
    session,
    balances,
    balanceError,
    funding,
    fundingInFlight,
    fundingRetryIn: Math.max(0, (retryAfterUnix ?? 0) - nowUnix),
    fundingAllowed: session?.kind === "guest" && canRequestFunds({ inFlight: fundingInFlight, retryAfterUnix, nowUnix }),
    status,
    pendingCount: pending.length,
    phantomAvailable,
    createGuest,
    connectPhantom,
    requestFunds,
    refreshBalances,
    forget,
  };
}

export function solLabel(balances: SeparatedBalances | null): string {
  if (!balances) return "Reading balances.";
  return `${formatLamports(balances.solLamports)} SOL`;
}

export function musdcLabel(balances: SeparatedBalances | null): string {
  if (!balances) return "Reading balances.";
  if (balances.musdcMicro === null) return "No mUSDC account";
  return `${formatMusdcMicro(balances.musdcMicro)} mUSDC`;
}
