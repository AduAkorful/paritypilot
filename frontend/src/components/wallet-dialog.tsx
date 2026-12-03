"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useAppWallet } from "@/components/providers";
import { musdc, sol } from "@/lib/money";

const action = "w-full rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper";

// A native modal keeps focus and scrolling inside the dialog, including on mobile.
export function WalletDialogButton({ children, className, initialOpen = false, next, continueWhenConnected }: {
  children: React.ReactNode; className?: string; initialOpen?: boolean; next?: string; continueWhenConnected?: boolean;
}) {
  const wallet = useAppWallet();
  const refreshWalletOptions = wallet.refreshWalletOptions;
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const open = useCallback(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
    void refreshWalletOptions();
  }, [refreshWalletOptions]);
  useEffect(() => {
    if (initialOpen) open();
  }, [initialOpen, open]);
  const budgetText = next ? new URL(next, "http://127.0.0.1").searchParams.get("budget") : null;
  const budget = budgetText && /^\d+$/.test(budgetText) ? BigInt(budgetText) : null;
  return <>
    <button type="button" className={className} onClick={() => {
      if (continueWhenConnected && next && wallet.session?.connectionState === "connected") router.push(next);
      else open();
    }}>{children}</button>
    <dialog ref={dialog} aria-labelledby={title} onClick={event => {
      if (event.target === event.currentTarget) {
        const bounds = event.currentTarget.getBoundingClientRect();
        if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) event.currentTarget.close();
      }
    }} className="fixed inset-0 m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md overflow-y-auto overscroll-contain rounded-[28px] border border-line bg-paper p-5 text-ink shadow-2xl backdrop:bg-black/65 sm:p-6">
      <div className="flex items-start justify-between gap-4">
        <div><p className="text-xs font-medium text-rule">Solana Devnet</p><h2 id={title} className="mt-1 text-2xl font-semibold tracking-tight">{wallet.session?.connectionState === "wrong_network" ? "Switch to Solana Devnet" : wallet.session ? "Your wallet" : "Connect a wallet"}</h2></div>
        <button type="button" aria-label="Close wallet dialog" className="grid size-9 shrink-0 place-items-center rounded-full border border-line text-xl text-muted hover:text-ink" onClick={() => dialog.current?.close()}>×</button>
      </div>
      {wallet.networkRefusal ? <p className="mt-4 text-sm text-held" role="alert">{wallet.networkRefusal}</p> : <>
        {wallet.session?.connectionState === "wrong_network" ? <>
          <p className="mt-4 text-sm leading-6 text-muted">Open {wallet.session.walletName ?? "your wallet"}, switch its Solana network to Devnet, then check the connection here.</p>
          <button type="button" className={`${action} mt-4`} disabled={wallet.connectingWallet} onClick={() => void wallet.recheckWalletNetwork()}>{wallet.connectingWallet ? "Checking network…" : "Check network again"}</button>
        </> : wallet.session ? <Connected budget={budget} /> : null}
        {wallet.status ? <p role="status" className="mt-3 text-sm text-held">{wallet.status}</p> : null}
        {wallet.session?.connectionState === "connected" && next ? <button type="button" onClick={() => { dialog.current?.close(); router.push(next); }} className={`${action} mt-5`}>{next.startsWith("/review?") ? "Continue to review" : "Continue"}</button> : null}
        <section className="mt-5 border-t border-line pt-4" aria-label="Available wallets">
          <h3 className="text-sm font-medium">{wallet.session ? "Switch wallet" : "Detected wallets"}</h3>
          {wallet.walletOptionsLoading ? <p role="status" className="mt-2 text-sm text-muted">Looking for connected wallets…</p> : wallet.walletOptions.length ? <ul className="mt-2 space-y-2">
            {wallet.walletOptions.map(option => {
              const active = wallet.session?.walletName === option.name;
              return <li key={option.id}><button type="button" disabled={active || wallet.connectingWallet} aria-label={active ? `${option.name} connected` : `Connect ${option.name}`} onClick={() => void wallet.connectWallet(option)} className="flex w-full items-center justify-between gap-4 rounded-xl border border-line px-4 py-3 text-left text-sm enabled:hover:border-rule disabled:opacity-60">
                <span className="flex min-w-0 items-center gap-3">
                  {option.icon && /^data:image\/(?:svg\+xml|png|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(option.icon)
                    // eslint-disable-next-line @next/next/no-img-element
                    ? <img src={option.icon} alt="" className="size-6 rounded-md" />
                    : <span aria-hidden="true" className="grid size-6 shrink-0 place-items-center rounded-md bg-slip text-xs">{option.name.charAt(0)}</span>}
                  <span className="truncate">{option.name}</span>
                </span><span className="shrink-0 text-xs text-muted">{active ? "Connected" : "Connect"}</span>
              </button></li>;
            })}
          </ul> : <p className="mt-2 text-sm text-muted">No compatible Solana wallet detected.</p>}
          {wallet.session?.kind !== "guest" ? <>
            <button type="button" className="mt-3 w-full rounded-xl border border-line px-4 py-3 text-left text-sm hover:border-rule" disabled={wallet.fundingInFlight || wallet.connectingWallet} onClick={() => void wallet.createGuest()}>Create a Guest wallet</button>
            <p className="mt-2 text-xs leading-5 text-muted">Guest keys stay in this browser. Clearing storage can make Guest funds inaccessible.</p>
          </> : null}
        </section>
        {wallet.session ? <button type="button" className="mt-4 text-sm text-muted hover:text-ink" onClick={() => {
          if (wallet.session?.kind !== "guest" || window.confirm("Delete the Guest key from this browser? Any balances or positions associated with it may become inaccessible.")) void wallet.forget();
        }}>{wallet.session.kind === "guest" ? "Forget this Guest wallet" : "Disconnect"}</button> : null}
      </>}
    </dialog>
  </>;
}

function Connected({ budget }: { budget: bigint | null }) {
  const wallet = useAppWallet();
  const [copyStatus, setCopyStatus] = useState<string | null>(null);
  const address = wallet.session?.publicKey;
  const solReady = (wallet.balances?.solLamports ?? 0n) > 0n;
  const collateralReady = budget === null ? (wallet.balances?.musdcMicro ?? 0n) > 0n : (wallet.balances?.musdcMicro ?? 0n) >= budget;
  const solFigure = wallet.balanceError ? "unavailable" : wallet.balances ? sol(wallet.balances.solLamports.toString()) ?? "unavailable" : "Reading";
  const musdcFigure = wallet.balanceError ? "unavailable" : !wallet.balances ? "Reading" : wallet.balances.musdcMicro === null ? "No mUSDC account" : musdc(wallet.balances.musdcMicro) ?? "unavailable";
  return (
    <>
      <p className="mt-4 text-sm font-medium">{wallet.session?.kind === "guest" ? "Guest wallet" : wallet.session?.walletName ?? "Connected wallet"}</p>
      <p className="mt-1 break-all font-mono text-xs text-muted">{address}</p>
      <dl className="mt-4 grid grid-cols-2 gap-3">
        <div><dt className="text-sm text-muted">SOL</dt><dd className="break-all font-mono text-base tracking-tight">{solFigure}</dd></div>
        <div><dt className="text-sm text-muted">mUSDC</dt><dd className="break-all font-mono text-base tracking-tight">{musdcFigure}</dd></div>
      </dl>
      <p className="mt-3 text-sm text-muted" role="status">
        {wallet.balances ? `SOL ${solReady ? "available" : "needed for transaction fees"} · mUSDC ${collateralReady ? "available" : budget === null ? "needed for collateral" : `below the ${musdc(budget)} mUSDC selected budget`}` : wallet.balanceError ?? "Checking Devnet balances."}
      </p>
      {wallet.funding?.message ? <p className="mt-4 text-sm text-held">{wallet.funding.message}</p> : null}
      {!solReady ? <a href="https://faucet.solana.com/" target="_blank" rel="noreferrer" className="mt-3 inline-block text-sm text-rule">Open Solana Devnet faucet</a> : null}
      {address ? <button type="button" className="ml-3 text-sm text-rule" onClick={async () => {
        try { await navigator.clipboard.writeText(address); setCopyStatus("Wallet address copied."); }
        catch { setCopyStatus("Copy the wallet address above."); }
      }}>Copy wallet address</button> : null}
      {copyStatus ? <p role="status" className="text-sm text-muted">{copyStatus}</p> : null}
      {wallet.fundingRetryIn > 0 ? <p className="mt-2 text-sm text-muted">Retry funding in {wallet.fundingRetryIn} seconds.</p> : null}
      <div className="mt-6 grid gap-2 text-sm">
        {wallet.session?.kind === "guest" ? (
          <button type="button" className="rounded-2xl border border-line px-4 py-3 text-left" disabled={!wallet.fundingAllowed || wallet.fundingInFlight} onClick={() => void wallet.requestFunds()}>
            {wallet.fundingInFlight ? "Requesting test funds" : "Request test funds"}
          </button>
        ) : null}
        <button type="button" className="rounded-2xl border border-line px-4 py-3 text-left" onClick={() => void wallet.refreshBalances()}>Read balances again</button>
      </div>
    </>
  );
}
