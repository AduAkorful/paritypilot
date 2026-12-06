"use client";

import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import { BrandMark } from "@/components/brand-mark";
import { useAppWallet } from "@/components/wallet-context";
import { sol, usdMicro } from "@/lib/money";
import { BROWSER_WALLETS_ENABLED } from "@/wallet/browser-wallets";
import { GuestReplaceRequired } from "@/wallet/use-wallet";

type OpenOptions = { next?: string };
const DialogContext = createContext<{ open: (options?: OpenOptions) => void } | null>(null);

const installLinks = [
  { name: "Phantom", href: "https://phantom.com/download" },
  { name: "Solflare", href: "https://solflare.com/download" },
] as const;

function deepLinks(): Array<{ name: string; href: string }> {
  const url = encodeURIComponent(window.location.href);
  const ref = encodeURIComponent(window.location.origin);
  return [
    { name: "Phantom", href: `https://phantom.app/ul/browse/${url}?ref=${ref}` },
    { name: "Solflare", href: `https://solflare.com/ul/v1/browse/${url}?ref=${ref}` },
  ];
}

// A wallet supplies its own logo as a data URI. Anything else is ignored, so a wallet cannot point the page at a remote image.
const SAFE_ICON = /^data:image\/(?:svg\+xml|png|webp|gif);base64,[A-Za-z0-9+/=]+$/;

/** The provider's own logo when it gives one, otherwise a plain initial. */
function WalletLogo({ icon, name }: { icon?: string; name: string }) {
  if (icon && SAFE_ICON.test(icon)) {
    // eslint-disable-next-line @next/next/no-img-element
    return <span className="ac-logo"><img src={icon} alt="" /></span>;
  }
  return <span className="ac-logo ac-logo-mono" aria-hidden="true">{name.charAt(0).toUpperCase()}</span>;
}

function GuestLogo() {
  return (
    <span className="ac-logo ac-logo-guest" aria-hidden="true">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><circle cx="8" cy="15" r="4" /><path d="M11 12l8-8M16 7l2.5 2.5M14 9l2 2" /></svg>
    </span>
  );
}

const Chevron = () => <span className="ac-go" aria-hidden="true">›</span>;

function isMobileBrowser(): boolean {
  return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));
}

/** One native modal for the whole app; every WalletDialogButton opens it. */
export function WalletDialogProvider({ children }: { children: React.ReactNode }) {
  const wallet = useAppWallet();
  const refreshWalletOptions = wallet.refreshWalletOptions;
  const dialog = useRef<HTMLDialogElement>(null);
  const [next, setNext] = useState<string | undefined>();
  // A new generation on every open clears revealed keys and half-filled forms from the previous visit.
  const [generation, setGeneration] = useState(0);
  const open = useCallback((options?: OpenOptions) => {
    setNext(options?.next);
    setGeneration(value => value + 1);
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
    void refreshWalletOptions();
  }, [refreshWalletOptions]);
  const value = useMemo(() => ({ open }), [open]);
  const title = useId();
  return <DialogContext.Provider value={value}>
    {children}
    <dialog ref={dialog} aria-labelledby={title} onClick={event => {
      if (event.target === event.currentTarget) {
        const bounds = event.currentTarget.getBoundingClientRect();
        if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) event.currentTarget.close();
      }
    }} className="card ac-dialog">
      {/* The body only exists after the first open, so it never renders on the server and can read the browser directly. */}
      {generation > 0 ? <WalletDialogBody key={generation} title={title} close={() => dialog.current?.close()} next={next} /> : null}
    </dialog>
  </DialogContext.Provider>;
}

export function WalletDialogButton({ children, className, initialOpen = false, next, continueWhenConnected }: {
  children: React.ReactNode; className?: string; initialOpen?: boolean; next?: string; continueWhenConnected?: boolean;
}) {
  const wallet = useAppWallet();
  const router = useRouter();
  const context = useContext(DialogContext);
  if (!context) throw new Error("Wallet dialog provider is missing.");
  const { open } = context;
  const opened = useRef(false);
  useEffect(() => {
    if (!initialOpen || opened.current) return;
    opened.current = true;
    open({ next });
  }, [initialOpen, next, open]);
  return <button type="button" className={className} aria-haspopup="dialog" onClick={() => {
    if (continueWhenConnected && next && wallet.session?.connectionState === "connected") router.push(next);
    else open({ next });
  }}>{children}</button>;
}

function WalletDialogBody({ title, close, next }: { title: string; close: () => void; next?: string }) {
  const wallet = useAppWallet();
  const router = useRouter();
  const [mobile] = useState(isMobileBrowser);
  const budgetText = next ? new URL(next, "http://127.0.0.1").searchParams.get("budget") : null;
  const budget = budgetText && /^\d+$/.test(budgetText) ? BigInt(budgetText) : null;
  const detectedNames = new Set(wallet.walletOptions.map(option => option.name.trim().toLowerCase()));
  const missingKnown = installLinks.filter(link => !detectedNames.has(link.name.toLowerCase()));
  const wrongNetwork = wallet.session?.connectionState === "wrong_network";
  const guest = wallet.session?.kind === "guest";
  const heading = wrongNetwork ? "Switch to Solana Devnet" : wallet.session ? "Your wallet" : BROWSER_WALLETS_ENABLED ? "Connect a wallet" : "Start with a Guest wallet";
  return <>
    <button type="button" aria-label="Close wallet dialog" className="ac-x" onClick={close}><span aria-hidden="true">✕</span></button>
    <div className="ac-hero">
      <span className="ac-mark"><BrandMark width={34} /></span>
      <h2 id={title} className="ac-dialog-title">{heading}</h2>
      <p className="ac-eyebrow">Solana Devnet · test funds only</p>
    </div>
    {wallet.networkRefusal ? <p className="ac-alert" role="alert">ParityPilot only runs on Solana Devnet. {wallet.networkRefusal} Reconnect or choose another wallet to check again.</p> : null}
    {wrongNetwork ? <>
      <p className="ac-p">Open {wallet.session?.walletName ?? "your wallet"}, switch its Solana network to Devnet, then check the connection here.</p>
      <button type="button" className="btn btn-primary ac-wide" disabled={wallet.connectingWallet} onClick={() => void wallet.recheckWalletNetwork()}>{wallet.connectingWallet ? "Checking network…" : "Check network again"}</button>
    </> : wallet.session ? <Connected budget={budget} /> : null}
    {wallet.status ? <p role="status" className="ac-status">{wallet.status}</p> : null}
    {wallet.session?.connectionState === "connected" && next ? <button type="button" onClick={() => { close(); router.push(next); }} className="btn btn-buy ac-continue">Continue</button> : null}
    {!BROWSER_WALLETS_ENABLED && guest ? null : <section className="ac-pick" aria-label="Available wallets">
      {wallet.session ? <h3 className="ac-sub">Switch wallet</h3> : null}
      <ul className="ac-wallets">
        {wallet.walletOptionsLoading ? <li><p role="status" className="ac-wrow ac-wrow-quiet"><span className="ac-logo ac-logo-mono" aria-hidden="true">…</span><span><b>Looking for wallets</b><small>Checking this browser</small></span></p></li> : null}
        {wallet.walletOptions.map(option => {
          const active = wallet.session?.walletName === option.name;
          return <li key={option.id}><button type="button" className="ac-wrow" disabled={active || wallet.connectingWallet} aria-label={active ? `${option.name} connected` : `Connect ${option.name}`} onClick={() => void wallet.connectWallet(option)}>
            <WalletLogo icon={option.icon} name={option.name} />
            <span><b>{option.name}</b><small>{active ? "Connected" : "Detected in this browser"}</small></span>
            {active ? <span className="chip good">Connected</span> : <Chevron />}
          </button></li>;
        })}
        {guest ? null : <li><button type="button" className="ac-wrow" disabled={wallet.fundingInFlight || wallet.connectingWallet} onClick={() => void wallet.createGuest()}>
          <GuestLogo />
          <span><b>{BROWSER_WALLETS_ENABLED ? "Guest wallet" : "Create a Guest wallet"}</b><small>A key kept in this browser</small></span>
          <span className="chip">Test funds</span>
        </button></li>}
      </ul>
      {BROWSER_WALLETS_ENABLED && !wallet.walletOptionsLoading && wallet.walletOptions.length === 0 ? <p className="ac-quiet ac-none">No Solana wallet was found in this browser. Use a Guest wallet, or get {installLinks.map((link, index) => <span key={link.name}>{index ? " or " : ""}<a className="pp-link" href={link.href} target="_blank" rel="noreferrer">{link.name}<span className="sr-only"> (opens in a new tab)</span></a></span>)} and reopen this dialog.</p> : null}
      {BROWSER_WALLETS_ENABLED && !wallet.walletOptionsLoading && mobile && missingKnown.length ? <div className="ac-install">
        <p className="ac-quiet">On a phone, open this page inside a wallet app:</p>
        <ul className="ac-links ac-plain-list">{deepLinks().filter(link => missingKnown.some(item => item.name === link.name)).map(link => <li key={link.name}><a className="btn btn-ghost btn-sm" href={link.href}>Open in {link.name}</a></li>)}</ul>
      </div> : null}
    </section>}
    <GuestControls />
    {wallet.session ? <button type="button" className="ac-linkbtn ac-forget" onClick={() => {
      if (wallet.session?.kind !== "guest" || window.confirm("Delete the Guest key from this browser? Export it first if you want to use this Guest wallet again.")) void wallet.forget();
    }}>{wallet.session.kind === "guest" ? "Forget this Guest wallet" : "Disconnect"}</button> : null}
    <p className="ac-fine">{BROWSER_WALLETS_ENABLED ? "Connecting shares your wallet address and nothing else. Nothing is sent without your approval." : "The Guest wallet signs inside this page, so a basket is bought on one click. This browser keeps it, so you use the same wallet each visit."}</p>
  </>;
}

function GuestControls() {
  const wallet = useAppWallet();
  const guest = wallet.session?.kind === "guest";
  const [importing, setImporting] = useState(false);
  const [importText, setImportText] = useState("");
  const [importError, setImportError] = useState<string | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const runImport = async (replace = false) => {
    setImportBusy(true);
    setImportError(null);
    try {
      await wallet.importGuest(importText, { replace });
      setImportText("");
      setImporting(false);
    } catch (error) {
      if (error instanceof GuestReplaceRequired) {
        if (window.confirm(`A different Guest wallet (${error.storedPublicKey.slice(0, 4)}…${error.storedPublicKey.slice(-4)}) is stored in this browser. Replace it? Export that key first if you still need it.`)) {
          setImportBusy(false);
          await runImport(true);
          return;
        }
        setImportError("Import cancelled. The stored Guest wallet was kept.");
      } else setImportError(error instanceof Error ? error.message : "The key could not be imported.");
    } finally {
      setImportBusy(false);
    }
  };
  return <section className="ac-section" aria-label="Guest wallet">
    <h3 className="ac-sub">About the Guest wallet</h3>
    <p className="ac-quiet">A Guest wallet is a key kept in this browser for Devnet test funds only. Never send real funds to it. Clearing site data deletes the key unless you export it.</p>
    <div className="ac-keys">
      {guest ? <GuestExport /> : null}
      {!importing ? <button type="button" className="ac-linkbtn" onClick={() => setImporting(true)}>{guest ? "Import a different Guest key" : "Import a Guest key"}</button> : null}
    </div>
    {importing ? <form className="ac-form" onSubmit={event => { event.preventDefault(); void runImport(); }}>
      <label htmlFor="guest-import">Exported Guest key</label>
      <textarea id="guest-import" className="ac-textarea" rows={3} autoComplete="off" spellCheck={false} value={importText} onChange={event => setImportText(event.target.value)} aria-describedby="guest-import-help" />
      <p id="guest-import-help" className="ac-quiet">Paste a key you exported from ParityPilot. Only import Devnet test keys, never a key that holds real funds.</p>
      {importError ? <p role="status" className="ac-status">{importError}</p> : null}
      <div className="ac-row">
        <button type="submit" className="btn btn-primary btn-sm" disabled={importBusy || !importText.trim()}>{importBusy ? "Importing…" : "Import key"}</button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setImporting(false); setImportText(""); setImportError(null); }}>Cancel</button>
      </div>
    </form> : null}
  </section>;
}

function GuestExport() {
  const wallet = useAppWallet();
  const [stage, setStage] = useState<"hidden" | "confirm" | "shown">("hidden");
  const [key, setKey] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const reveal = async () => {
    try { setKey(await wallet.exportGuestKey()); setStage("shown"); setMessage(null); }
    catch (error) { setMessage(error instanceof Error ? error.message : "The key could not be exported."); }
  };
  if (stage === "hidden") return <button type="button" className="btn btn-ghost btn-sm" onClick={() => setStage("confirm")}>Export key</button>;
  if (stage === "confirm") return <div className="ac-warnbox">
    <p><b>Anyone who sees this key controls this Guest wallet.</b> Show it only on a screen nobody else can see.</p>
    <p className="ac-quiet">Use it to restore this Guest wallet later with “Import a Guest key”. It holds Devnet test funds only.</p>
    <div className="ac-row">
      <button type="button" className="btn btn-primary btn-sm" onClick={() => void reveal()}>Show key</button>
      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setStage("hidden")}>Cancel</button>
    </div>
    {message ? <p role="status" className="ac-status">{message}</p> : null}
  </div>;
  return <div className="ac-form">
    <label htmlFor="guest-export">Guest private key · Devnet only</label>
    <textarea id="guest-export" readOnly className="ac-textarea" rows={3} value={key ?? ""} onFocus={event => event.currentTarget.select()} />
    <div className="ac-row">
      <button type="button" className="btn btn-ghost btn-sm" onClick={async () => {
        try { await navigator.clipboard.writeText(key ?? ""); setMessage("Key copied. Store it somewhere private."); }
        catch { setMessage("Copy failed. Select the key above and copy it manually."); }
      }}>Copy key</button>
      <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setKey(null); setStage("hidden"); setMessage(null); }}>Hide key</button>
    </div>
    {message ? <p role="status" className="ac-quiet">{message}</p> : null}
  </div>;
}

function Connected({ budget }: { budget: bigint | null }) {
  const wallet = useAppWallet();
  const [copyStatus, setCopyStatus] = useState<string | null>(null);
  const address = wallet.session?.publicKey;
  const solReady = (wallet.balances?.solLamports ?? 0n) > 0n;
  const collateralReady = budget === null ? (wallet.balances?.musdcMicro ?? 0n) > 0n : (wallet.balances?.musdcMicro ?? 0n) >= budget;
  const solFigure = wallet.balanceError ? "unavailable" : wallet.balances ? sol(wallet.balances.solLamports.toString()) ?? "unavailable" : "Reading";
  const collateralFigure = wallet.balanceError ? "unavailable" : !wallet.balances ? "Reading" : wallet.balances.musdcMicro === null ? "No test USDC account yet" : usdMicro(wallet.balances.musdcMicro) ?? "unavailable";
  const name = wallet.session?.kind === "guest" ? "Guest wallet" : wallet.session?.walletName ?? "Connected wallet";
  return (
    <>
      <div className="acct">
        {wallet.session?.kind === "guest" ? <GuestLogo /> : <WalletLogo icon={wallet.walletOptions.find(option => option.name === wallet.session?.walletName)?.icon} name={name} />}
        <div><b className="num ac-addr">{address}</b><small>{name} · Solana Devnet</small></div>
        {address ? <button type="button" className="btn btn-ghost btn-sm" aria-label="Copy wallet address" onClick={async () => {
          try { await navigator.clipboard.writeText(address); setCopyStatus("Wallet address copied."); }
          catch { setCopyStatus("Copy failed. Select the address above and copy it manually."); }
        }}>Copy</button> : null}
      </div>
      {copyStatus ? <p role="status" className="ac-quiet">{copyStatus}</p> : null}
      {wallet.session && wallet.session.kind !== "guest" ? <p className="ac-quiet">Baskets you create with this wallet are kept for this browser. Open ParityPilot in this browser to see them again.</p> : null}
      <dl className="sums ac-balances">
        <div><dt>Test USDC · Devnet</dt><dd className="num">{collateralFigure}</dd></div>
        <div><dt>SOL for network fees · Devnet</dt><dd className="num">{solFigure}</dd></div>
      </dl>
      <p className="ac-quiet" role="status">
        {wallet.balances ? `SOL ${solReady ? "available" : "needed for network fees"} · test USDC ${collateralReady ? "available" : budget === null ? "needed for baskets" : `below the ${usdMicro(budget)} budget`}` : wallet.balanceError ?? "Checking Devnet balances."}
      </p>
      {wallet.funding?.message ? <p className="ac-status">{wallet.funding.message}</p> : null}
      {wallet.fundingRetryIn > 0 ? <p className="ac-quiet">Retry funding in {wallet.fundingRetryIn} seconds.</p> : null}
      <div className="ac-stack">
        {wallet.session?.kind === "guest" ? (
          <button type="button" className="btn btn-primary" disabled={!wallet.fundingAllowed || wallet.fundingInFlight} onClick={() => void wallet.requestFunds()}>
            {wallet.fundingInFlight ? "Requesting test funds…" : "Get test funds"}
          </button>
        ) : null}
        <button type="button" className="btn btn-ghost" onClick={() => void wallet.refreshBalances()}>Read balances again</button>
        {!solReady ? <a href="https://faucet.solana.com/" target="_blank" rel="noreferrer" className="btn btn-ghost">Open Solana Devnet faucet <span className="sr-only">(opens in a new tab)</span></a> : null}
      </div>
    </>
  );
}
