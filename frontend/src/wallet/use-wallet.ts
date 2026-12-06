"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import type { NetworkConfig } from "@paritypilot/protocol/network";
import { BROWSER_WALLETS_ENABLED } from "./browser-wallets";
import { readActiveWallet, rememberActiveWallet, type GuestStore } from "./guest-storage";
import type { FaucetReport } from "./funding";
import { ALERT_PREFERENCE_AUTH_PREFIX } from "@paritypilot/domain/wallet-alert-preferences";
import { NOTIFICATION_AUTH_PREFIX } from "@paritypilot/domain/wallet-notifications";
import { CLAIM_AUTH_PREFIX, SETTLEMENT_AUTH_PREFIX } from "@paritypilot/domain/wallet-settlement";
import { BASKET_AUTH_PREFIX } from "@paritypilot/domain/wallet-basket";
import type { bindWalletExecution } from "./execution-authorization";
import type { BrowserWalletProvider } from "./phantom";
import type { WalletOption } from "./standard-wallet";
import { backendUrl } from "../lib/backend";
import { revokeReadSession } from "./read-session";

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
  walletOptions: WalletOption[];
  walletOptionsLoading: boolean;
  refreshWalletOptions: () => Promise<void>;
  connectingWallet: boolean;
  createGuest: () => Promise<void>;
  connectWallet: (option: WalletOption) => Promise<void>;
  recheckWalletNetwork: () => Promise<void>;
  requestFunds: () => Promise<void>;
  refreshBalances: () => Promise<void>;
  forget: () => Promise<void>;
  signReadMessage: (message: string) => Promise<Uint8Array>;
  signBasketMessage: (message: string) => Promise<Uint8Array>;
  signSettlementMessage: (message: string) => Promise<Uint8Array>;
  signNotificationMessage: (message: string) => Promise<Uint8Array>;
  signAlertSettingsMessage: (message: string) => Promise<Uint8Array>;
  signOperatorMessage: (message: string) => Promise<Uint8Array>;
  executionAuthorization: (session: WalletSession, backend: string, signal: AbortSignal) => Promise<ReturnType<typeof bindWalletExecution>>;
  /** Whether the connected browser wallet can sign several transactions in one approval. */
  signsBatches: () => boolean;
  exportGuestKey: () => Promise<string>;
  importGuest: (secret: string, options?: { replace?: boolean }) => Promise<void>;
};

/** Thrown by `importGuest` when another Guest key is already stored and `replace` was not confirmed. */
export class GuestReplaceRequired extends Error {
  constructor(readonly storedPublicKey: string) { super("Another Guest wallet is stored in this browser."); }
}

/** Only the protocol's explicit Devnet guard locks the app; ordinary wallet or RPC errors never do. */
export function isDevnetRefusal(error: unknown): error is Error {
  return error instanceof Error && (error as { code?: unknown }).code === "devnet_send_refused";
}

function refusalText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "This app only runs on Solana Devnet.";
}

const genesisHashes = new Map<string, Promise<string>>();

const walletMessagePrefixes = {
  portfolio: "ParityPilot wallet read authorization v1\nPurpose: Read portfolio and activity only\n",
  baskets: BASKET_AUTH_PREFIX,
  settlement: SETTLEMENT_AUTH_PREFIX,
  claims: CLAIM_AUTH_PREFIX,
  notifications: NOTIFICATION_AUTH_PREFIX,
  "alert-settings": ALERT_PREFERENCE_AUTH_PREFIX,
} as const;
type WalletMessagePurpose = keyof typeof walletMessagePrefixes;

function walletConnectionState(provider: BrowserWalletProvider): WalletSession["connectionState"] {
  return provider.supportsDevnet?.() === false ? "wrong_network" : "connected";
}

function externalSession(publicKey: string, option: WalletOption, provider: BrowserWalletProvider): WalletSession {
  return { ...toPublicSession(publicKey, option.id === "phantom" ? "phantom" : "external"),
    walletName: option.name, connectionState: walletConnectionState(provider) };
}

function browserStore(): GuestStore {
  return localStorage;
}

async function readServer(path: string): Promise<Record<string, unknown> | null> {
  const configured = backendUrl();
  if (!configured.ok) return null;
  try {
    const response = await fetch(`${configured.origin}${path}`, { cache: "no-store", signal: AbortSignal.timeout(8_000) });
    return response.ok ? await response.json() as Record<string, unknown> : null;
  } catch { return null; }
}

async function readServerBalances(publicKey: string): Promise<{ solLamports: bigint; musdcMicro: bigint | null } | null> {
  const body = await readServer(`/wallet/balances?address=${publicKey}`);
  const sol = body?.solLamports, usdc = body?.musdcMicro;
  if (typeof sol !== "string" || !/^\d+$/.test(sol) || (usdc !== null && (typeof usdc !== "string" || !/^\d+$/.test(usdc)))) return null;
  return { solLamports: BigInt(sol), musdcMicro: usdc === null ? null : BigInt(usdc) };
}

async function readServerGenesisHash(): Promise<string | null> {
  const hash = (await readServer("/network"))?.genesisHash;
  return typeof hash === "string" && hash.length > 0 ? hash : null;
}

async function loadPublicNetwork(): Promise<NetworkConfig> {
  const networkModule = await import("@paritypilot/protocol/network");
  const network: NetworkConfig = {
    cluster: process.env.NEXT_PUBLIC_SOLANA_CLUSTER ?? "devnet",
    rpcUrl: process.env.NEXT_PUBLIC_SOLANA_RPC_URL ?? "https://api.devnet.solana.com",
    programId: process.env.NEXT_PUBLIC_PREDICT_PROGRAM_ID ?? networkModule.PREDICT_PROGRAM_ID,
    collateralMint: process.env.NEXT_PUBLIC_PREDICT_COLLATERAL_MINT ?? networkModule.DEVNET_MUSDC_MINT,
  };
  networkModule.assertDevnetSendAllowed(network);
  return network;
}

async function signGuestPurpose(purpose: WalletMessagePurpose, secret: Uint8Array, message: string): Promise<Uint8Array> {
  const signer = await import("./read-auth");
  switch (purpose) {
    case "portfolio": return signer.signGuestRead(secret, message);
    case "baskets": return signer.signGuestBasket(secret, message);
    case "settlement": return signer.signGuestSettlement(secret, message);
    case "claims": return signer.signGuestClaim(secret, message);
    case "notifications": return signer.signGuestNotifications(secret, message);
    case "alert-settings": return signer.signGuestAlertPreferences(secret, message);
  }
}

export function useWallet(): WalletView {
  const sessionRef = useRef<WalletSession | null>(null);
  const secretRef = useRef<Uint8Array | null>(null);
  const providerRef = useRef<BrowserWalletProvider | null>(null);
  const connectingRef = useRef(false);
  const busyRef = useRef(false);
  const [session, setSession] = useState<WalletSession | null>(null);
  const [networkRefusal, setNetworkRefusal] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingWalletAction[]>([]);
  const [balances, setBalances] = useState<SeparatedBalances | null>(null);
  const [balanceError, setBalanceError] = useState<string | null>(null);
  const [funding, setFunding] = useState<FaucetReport | null>(null);
  const [fundingInFlight, setFundingInFlight] = useState(false);
  const [retryAfterUnix, setRetryAfterUnix] = useState<number | null>(null);
  const [nowUnix, setNowUnix] = useState(0);
  const [status, setStatus] = useState<string | null>(null);
  const [walletOptions, setWalletOptions] = useState<WalletOption[]>([]);
  const [walletOptionsLoading, setWalletOptionsLoading] = useState(false);
  const optionsLoadingRef = useRef(false);
  const [connectingWallet, setConnectingWallet] = useState(false);

  const adopt = useCallback((next: WalletSession | null) => {
    const previous = sessionRef.current;
    const backend = backendUrl();
    if (backend.ok && previous && (previous.kind !== next?.kind || previous.publicKey !== next?.publicKey)) {
      revokeReadSession(backend.origin, previous.publicKey);
    }
    sessionRef.current = next;
    // A wallet change gets a fresh Devnet check rather than inheriting an earlier refusal.
    setNetworkRefusal(null);
    setBalances(null);
    setBalanceError(null);
    setPending(actions => pendingAfterWalletChange(previous, next, actions));
    setSession(next);
  }, []);

  const readBalances = useCallback(
    async (publicKey: string) => {
      setBalanceError(null);
      let network: NetworkConfig;
      try {
        network = await loadPublicNetwork();
        setNetworkRefusal(null);
      } catch (error) {
        if (isDevnetRefusal(error)) setNetworkRefusal(refusalText(error));
        if (sessionRef.current?.publicKey === publicKey) setBalanceError("Devnet configuration is unavailable.");
        return;
      }
      if (!network.rpcUrl) return;
      try {
        const [{ Connection, PublicKey }, { readOwnerBalances }] = await Promise.all([
          import("@solana/web3.js"), import("@paritypilot/protocol/balances"),
        ]);
        // The server reads through its own RPC. The public endpoint is the fallback: it refuses a busy address.
        const read = await readServerBalances(publicKey) ??
          await readOwnerBalances(new Connection(network.rpcUrl, "confirmed"), new PublicKey(publicKey), new PublicKey(network.collateralMint));
        if (sessionRef.current?.publicKey === publicKey) setBalances(read);
      } catch {
        if (sessionRef.current?.publicKey === publicKey) setBalanceError("Devnet balances could not be read.");
      }
    },
    [],
  );

  const refreshBalances = useCallback(async () => {
    if (!session || session.connectionState !== "connected") return;
    await readBalances(session.publicKey);
  }, [readBalances, session]);

  const requestFunds = useCallback(async () => {
    if (!session || session.kind !== "guest" || busyRef.current) return;
    const now = Math.floor(Date.now() / 1000);
    setNowUnix(now);
    if (!canRequestFunds({ inFlight: fundingInFlight, retryAfterUnix, nowUnix: now })) return;
    busyRef.current = true;
    setFundingInFlight(true);
    try {
      await loadPublicNetwork();
      setNetworkRefusal(null);
      const { requestGuestFunds } = await import("./funding");
      const report = await requestGuestFunds(session.publicKey);
      setFunding(report);
      if (report.retryAfterSeconds !== null) setRetryAfterUnix(now + report.retryAfterSeconds);
    } catch (error) {
      if (isDevnetRefusal(error)) setNetworkRefusal(refusalText(error));
      else setFunding({ ok: false, message: error instanceof Error && error.message ? error.message : "Devnet test funds could not be requested.", retryAfterSeconds: null });
    } finally {
      busyRef.current = false;
      setFundingInFlight(false);
    }
    await refreshBalances();
  }, [fundingInFlight, refreshBalances, retryAfterUnix, session]);

  const createGuest = useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setFundingInFlight(true);
    try {
      try { await loadPublicNetwork(); setNetworkRefusal(null); }
      catch (error) {
        if (isDevnetRefusal(error)) setNetworkRefusal(refusalText(error));
        else setStatus("The Guest wallet could not be created. Try again.");
        return;
      }
      const { createGuestIdentity, loadGuest, saveGuest } = await import("./guest");
      const { requestGuestFunds } = await import("./funding");
      const restoredGuest = loadGuest(browserStore());
      const identity = restoredGuest ?? createGuestIdentity();
      if (restoredGuest) rememberActiveWallet(browserStore(), "guest");
      else saveGuest(browserStore(), identity);
      providerRef.current = null;
      secretRef.current = identity.secretKey;
      adopt(toPublicSession(identity.publicKey, "guest"));
      setStatus(null);
      if (restoredGuest) return;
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
  }, [adopt, readBalances]);

  const refreshWalletOptions = useCallback(async () => {
    if (!BROWSER_WALLETS_ENABLED || optionsLoadingRef.current) return;
    optionsLoadingRef.current = true;
    setWalletOptionsLoading(true);
    try {
      const { installedWalletOptions } = await import("./standard-wallet");
      setWalletOptions(installedWalletOptions());
    } catch {
      setStatus("Wallet extensions could not be detected in this browser.");
    } finally {
      optionsLoadingRef.current = false;
      setWalletOptionsLoading(false);
    }
  }, []);

  const connectWallet = useCallback(async (option: WalletOption) => {
    if (!BROWSER_WALLETS_ENABLED || connectingRef.current) return;
    connectingRef.current = true;
    setConnectingWallet(true);
    const previous = sessionRef.current;
    try {
      await loadPublicNetwork();
      setNetworkRefusal(null);
      const { resolveInstalledWallet } = await import("./standard-wallet");
      const provider = resolveInstalledWallet(option.id);
      if (!provider) { setStatus(`${option.name} is no longer available in this browser.`); return; }
      const connected = await provider.connect();
      if (sessionRef.current !== previous) return;
      providerRef.current = provider;
      secretRef.current = null;
      rememberActiveWallet(browserStore(), option.id);
      adopt(externalSession(connected.publicKey.toBase58(), option, provider));
      setStatus(null);
    } catch (error) {
      if (isDevnetRefusal(error)) setNetworkRefusal(refusalText(error));
      else {
        const { describeConnectError } = await import("./phantom");
        setStatus(describeConnectError(error));
      }
    } finally {
      connectingRef.current = false;
      setConnectingWallet(false);
    }
  }, [adopt]);

  const recheckWalletNetwork = useCallback(async () => {
    const current = sessionRef.current, provider = providerRef.current;
    if (!current || !provider || current.kind === "guest" || connectingRef.current) return;
    connectingRef.current = true;
    setConnectingWallet(true);
    try {
      const { publicKey } = await provider.connect({ onlyIfTrusted: true });
      if (sessionRef.current !== current || providerRef.current !== provider) return;
      const connectionState = walletConnectionState(provider);
      adopt({ ...current, publicKey: publicKey.toBase58(), connectionState });
      setStatus(connectionState === "wrong_network" ? "This wallet is still reporting a network other than Devnet." : null);
    } catch {
      if (sessionRef.current === current) setStatus("Reconnect your wallet after switching to Solana Devnet.");
    } finally {
      connectingRef.current = false;
      setConnectingWallet(false);
    }
  }, [adopt]);

  const signPurposeMessage = useCallback(async (message: string, purpose: WalletMessagePurpose, expected?: WalletSession) => {
    const current = sessionRef.current;
    const prefix = walletMessagePrefixes[purpose];
    if (!current || current.connectionState !== "connected" || (expected !== undefined && current !== expected) ||
        !message.startsWith(prefix) || !message.includes(`\nWallet: ${current.publicKey}\n`)) {
      throw new Error("Connect the wallet again before verifying ownership.");
    }
    try { await loadPublicNetwork(); setNetworkRefusal(null); }
    catch (error) { if (isDevnetRefusal(error)) setNetworkRefusal(refusalText(error)); throw error; }
    let signature: Uint8Array;
    if (current.kind === "guest") {
      if (!secretRef.current) throw new Error("Guest wallet is unavailable.");
      signature = await signGuestPurpose(purpose, secretRef.current, message);
    } else {
      const provider = providerRef.current;
      if (!provider?.signMessage || provider.publicKey?.toBase58() !== current.publicKey) throw new Error("This wallet cannot sign a read message.");
      signature = (await provider.signMessage(new TextEncoder().encode(message), "utf8")).signature;
      if (provider.publicKey?.toBase58() !== current.publicKey) throw new Error("Wallet changed during verification.");
    }
    if (sessionRef.current !== current || signature.length !== 64) throw new Error("Wallet changed during verification.");
    return signature;
  }, []);

  const signReadMessage = useCallback((message: string) => signPurposeMessage(message, "portfolio"), [signPurposeMessage]);
  const signBasketMessage = useCallback((message: string) => signPurposeMessage(message, "baskets"), [signPurposeMessage]);

  const signSettlementMessage = useCallback((message: string) => signPurposeMessage(message, "settlement"), [signPurposeMessage]);

  const signNotificationMessage = useCallback((message: string) => signPurposeMessage(message, "notifications"), [signPurposeMessage]);
  const signAlertSettingsMessage = useCallback((message: string) => signPurposeMessage(message, "alert-settings"), [signPurposeMessage]);

  const signOperatorMessage = useCallback(async (message: string) => {
    const current = sessionRef.current;
    const prefix = "ParityPilot operator authorization v1\n";
    if (!current || current.connectionState !== "connected" || !message.startsWith(prefix) || !message.includes(`\nOperator: ${current.publicKey}\n`)) {
      throw new Error("Connect the operator wallet again before signing.");
    }
    try { await loadPublicNetwork(); setNetworkRefusal(null); }
    catch (error) { if (isDevnetRefusal(error)) setNetworkRefusal(refusalText(error)); throw error; }
    let signature: Uint8Array;
    if (current.kind === "guest") {
      if (!secretRef.current) throw new Error("Guest wallet is unavailable.");
      const { signGuestOperator } = await import("./read-auth");
      signature = await signGuestOperator(secretRef.current, message);
    } else {
      const provider = providerRef.current;
      if (!provider?.signMessage || provider.publicKey?.toBase58() !== current.publicKey) throw new Error("This wallet cannot sign an operator message.");
      signature = (await provider.signMessage(new TextEncoder().encode(message), "utf8")).signature;
      if (provider.publicKey?.toBase58() !== current.publicKey) throw new Error("Wallet changed during verification.");
    }
    if (sessionRef.current !== current || signature.length !== 64) throw new Error("Wallet changed during verification.");
    return signature;
  }, []);

  const executionAuthorization = useCallback(async (expected: WalletSession, backend: string, signal: AbortSignal) => {
    let network: NetworkConfig;
    try { network = await loadPublicNetwork(); setNetworkRefusal(null); }
    catch (error) { if (isDevnetRefusal(error)) setNetworkRefusal(refusalText(error)); throw error; }
    const [{ bindWalletExecution }, { Connection }] = await Promise.all([
      import("./execution-authorization"), import("@solana/web3.js"),
    ]);
    return bindWalletExecution({
      session: expected, backend, signal, hosted: process.env.NEXT_PUBLIC_HOSTED_DEVNET_EXECUTION === "1", network,
      currentSession: () => sessionRef.current,
      guestSecret: () => secretRef.current,
      browserProvider: () => providerRef.current,
      // A cluster's genesis hash never changes, so one successful read per endpoint serves the whole visit.
      // Reading it before every signature made a busy public endpoint refuse the read and block the buy.
      readGenesisHash: () => {
        const known = genesisHashes.get(network.rpcUrl);
        if (known) return known;
        const reading = readServerGenesisHash().then(hash => hash ?? new Connection(network.rpcUrl, "confirmed").getGenesisHash());
        genesisHashes.set(network.rpcUrl, reading);
        reading.catch(() => { if (genesisHashes.get(network.rpcUrl) === reading) genesisHashes.delete(network.rpcUrl); });
        return reading;
      },
      signPurpose: signPurposeMessage,
    });
  }, [signPurposeMessage]);

  const signsBatches = useCallback(() => BROWSER_WALLETS_ENABLED && sessionRef.current?.kind !== "guest" && typeof providerRef.current?.signAllTransactions === "function", []);

  const exportGuestKey = useCallback(async () => {
    const current = sessionRef.current;
    if (current?.kind !== "guest" || !secretRef.current) throw new Error("Only a Guest wallet key can be exported.");
    const { encodeGuestSecret } = await import("./guest");
    return encodeGuestSecret(secretRef.current);
  }, []);

  const importGuest = useCallback(async (secret: string, options?: { replace?: boolean }) => {
    if (busyRef.current || connectingRef.current) throw new Error("Wait for the current wallet action to finish.");
    try { await loadPublicNetwork(); setNetworkRefusal(null); }
    catch (error) { if (isDevnetRefusal(error)) setNetworkRefusal(refusalText(error)); throw error; }
    const { decodeGuestSecret, saveGuest, storedGuestPublicKey } = await import("./guest");
    const identity = decodeGuestSecret(secret);
    const stored = storedGuestPublicKey(browserStore());
    if (stored && stored !== identity.publicKey && !options?.replace) throw new GuestReplaceRequired(stored);
    const previous = sessionRef.current, provider = providerRef.current;
    saveGuest(browserStore(), identity);
    providerRef.current = null;
    secretRef.current = identity.secretKey;
    adopt(toPublicSession(identity.publicKey, "guest"));
    setFunding(null);
    setStatus(null);
    if (previous && previous.kind !== "guest") await provider?.disconnect().catch(() => undefined);
  }, [adopt]);

  const forget = useCallback(async () => {
    const current = sessionRef.current, provider = providerRef.current;
    if (current?.kind === "guest") {
      const { forgetGuest } = await import("./guest");
      forgetGuest(browserStore());
    }
    if (current && current.kind !== "guest") browserStore().removeItem("paritypilot.wallet.active");
    secretRef.current = null;
    providerRef.current = null;
    adopt(null);
    setFunding(null);
    setStatus(null);
    if (current && current.kind !== "guest") await provider?.disconnect().catch(() => undefined);
  }, [adopt]);

  useEffect(() => {
    if (retryAfterUnix === null) return;
    const delay = Math.max(0, retryAfterUnix * 1000 - Date.now());
    const timer = setTimeout(() => setNowUnix(Math.floor(Date.now() / 1000)), delay);
    return () => clearTimeout(timer);
  }, [retryAfterUnix]);

  const storedWallet = typeof window === "undefined" ? null : readActiveWallet(browserStore());
  const storedOption = walletOptions.find(option => option.id === storedWallet);
  const storedWalletName = storedOption?.name;
  useEffect(() => {
    let cancelled = false;
    if (sessionRef.current || connectingRef.current) return;
    const canRestore = () => !cancelled && sessionRef.current === null && !connectingRef.current;
    async function restore() {
      if (!canRestore()) return;
      if (storedWallet === "guest") {
        const { loadGuest } = await import("./guest");
        const loaded = loadGuest(browserStore());
        if (loaded) {
          secretRef.current = loaded.secretKey;
          adopt(toPublicSession(loaded.publicKey, "guest"));
        }
        return;
      }
      if (!storedWallet || !BROWSER_WALLETS_ENABLED) return;
      const { resolveInstalledWallet } = await import("./standard-wallet");
      const provider = resolveInstalledWallet(storedWallet);
      if (!provider) return;
      try {
        const connected = await provider.connect({ onlyIfTrusted: true });
        if (!canRestore()) return;
        providerRef.current = provider;
        adopt(externalSession(connected.publicKey.toBase58(), {
          id: storedWallet, name: storedWalletName ?? (storedWallet === "phantom" ? "Phantom" : storedWallet.slice("standard:".length)),
        }, provider));
      } catch {
        if (canRestore()) setStatus("The wallet did not reconnect. Connect again to continue.");
      }
    }
    queueMicrotask(() => { void restore(); });
    return () => { cancelled = true; };
  }, [adopt, storedWallet, storedWalletName]);

  useEffect(() => {
    const provider = providerRef.current;
    if (!provider || !session || session.kind === "guest") return;
    const onAccount = (publicKey: { toBase58(): string } | null) => {
      const current = sessionRef.current;
      if (providerRef.current !== provider || !current || current.kind === "guest") return;
      if (!publicKey) {
        providerRef.current = null;
        adopt(null);
        setStatus("Wallet disconnected.");
        return;
      }
      const next = { ...current, publicKey: publicKey.toBase58(), connectionState: walletConnectionState(provider) };
      if (next.publicKey !== current.publicKey || next.connectionState !== current.connectionState) adopt(next);
    };
    if (provider.subscribe) return provider.subscribe(() => onAccount(provider.publicKey));
    const onDisconnect = () => onAccount(null);
    provider.on?.("accountChanged", onAccount);
    provider.on?.("disconnect", onDisconnect);
    return () => { provider.removeListener?.("accountChanged", onAccount); provider.removeListener?.("disconnect", onDisconnect); };
  }, [adopt, session]);

  useEffect(() => {
    if (!session || session.connectionState !== "connected") return;
    // A newly selected wallet must fetch its own balance immediately.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refreshBalances();
  }, [refreshBalances, session]);

  useEffect(() => {
    const changed = (event: StorageEvent) => {
      if (["paritypilot.wallet.active", "paritypilot.guest.v1", null].includes(event.key)) { secretRef.current = null; providerRef.current = null; adopt(null); }
    };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, [adopt]);

  const fundingRetryIn = Math.max(0, (retryAfterUnix ?? 0) - nowUnix);
  const fundingAllowed = session?.kind === "guest" && canRequestFunds({ inFlight: fundingInFlight, retryAfterUnix, nowUnix });
  const pendingCount = pending.length;
  // One stable object per state change keeps every consumer of the wallet context from re-rendering on unrelated renders.
  return useMemo(() => ({
    signReadMessage, signBasketMessage, signSettlementMessage, signNotificationMessage, signAlertSettingsMessage, signOperatorMessage,
    executionAuthorization, signsBatches, exportGuestKey, importGuest, networkRefusal, session, balances, balanceError, funding, fundingInFlight,
    fundingRetryIn, fundingAllowed, status, pendingCount, walletOptions, walletOptionsLoading, refreshWalletOptions, connectingWallet,
    createGuest, connectWallet, recheckWalletNetwork, requestFunds, refreshBalances, forget,
  }), [
    signReadMessage, signBasketMessage, signSettlementMessage, signNotificationMessage, signAlertSettingsMessage, signOperatorMessage,
    executionAuthorization, signsBatches, exportGuestKey, importGuest, networkRefusal, session, balances, balanceError, funding, fundingInFlight,
    fundingRetryIn, fundingAllowed, status, pendingCount, walletOptions, walletOptionsLoading, refreshWalletOptions, connectingWallet,
    createGuest, connectWallet, recheckWalletNetwork, requestFunds, refreshBalances, forget,
  ]);
}

export function solLabel(balances: SeparatedBalances | null): string {
  if (!balances) return "Reading balances.";
  return `${formatLamports(balances.solLamports)} SOL`;
}

export function musdcLabel(balances: SeparatedBalances | null): string {
  if (!balances) return "Reading balances.";
  if (balances.musdcMicro === null) return "No test USDC account";
  return `$${formatMusdcMicro(balances.musdcMicro)}`;
}
