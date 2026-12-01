"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { Shell } from "@/components/shell";
import { useAppWallet } from "@/components/providers";
import { musdc, sol } from "@/lib/money";
import { safeFrom } from "@/lib/rows";

const action = "w-full rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper";

export function WalletView() {
  const params = useSearchParams();
  const from = safeFrom(params.get("from"));
  const wallet = useAppWallet();
  const review = reviewHref(from);
  return (
    <Shell current="Wallet" step="key">
      <div className="mx-auto w-full max-w-md">
        {wallet.networkRefusal ? (
          <>
            <h1 className="text-4xl font-medium tracking-tight">The network refused</h1>
            <dl className="mt-8 space-y-4 font-mono text-3xl">
              <div className="flex items-baseline justify-between gap-4"><dt className="text-base text-muted">SOL</dt><dd>—</dd></div>
              <div className="flex items-baseline justify-between gap-4"><dt className="text-base text-muted">mUSDC</dt><dd>—</dd></div>
            </dl>
            <p className="mt-4 text-sm text-muted">{wallet.networkRefusal} A guest key and Phantom do not get around the lock. Balance reads and the faucet do not run.</p>
          </>
        ) : wallet.session ? (
          <Connected review={review} />
        ) : (
          <>
            <h1 className="text-4xl font-medium tracking-tight">Keep a key in this browser</h1>
            <section className="panel mt-6 rounded-[28px] px-6 py-6">
              <h2 className="text-lg">Guest key</h2>
              <p className="mt-2 text-sm leading-6 text-muted">The rehearsal signs with this key. The secret stays in this browser. The server cannot restore it. Devnet test assets have no monetary value.</p>
              <button type="button" className={`${action} mt-5`} disabled={wallet.fundingInFlight} onClick={() => void wallet.createGuest()}>Create a Devnet wallet</button>
            </section>
            <div className="mt-6 flex flex-col gap-3 text-sm">
              <Link href="/scanner" className="text-muted">Look at the board without a key</Link>
              <button type="button" className="text-left text-muted" onClick={() => void wallet.connectPhantom()}>Try Phantom</button>
              {wallet.status ? <p>{wallet.status}</p> : null}
            </div>
          </>
        )}
        <div className="mt-8 flex flex-wrap gap-4 text-sm">
          <Link href={from} className="text-rule">{from.startsWith("/size/") ? "Back to the size" : "Back"}</Link>
          {wallet.session && !wallet.networkRefusal ? (
            <button type="button" className="text-muted" onClick={() => {
              if (wallet.session?.kind !== "guest" ||
                  window.confirm("Delete the Guest key from this browser? Any balances or positions associated with it may become inaccessible.")) {
                void wallet.forget();
              }
            }}>{wallet.session.kind === "guest" ? "Forget this guest" : "Disconnect"}</button>
          ) : null}
        </div>
      </div>
    </Shell>
  );
}

function Connected({ review }: { review: string }) {
  const wallet = useAppWallet();
  const [copyStatus, setCopyStatus] = useState<string | null>(null);
  const address = wallet.session?.publicKey;
  const solReady = (wallet.balances?.solLamports ?? 0n) > 0n;
  const collateralReady = (wallet.balances?.musdcMicro ?? 0n) > 0n;
  const solFigure = wallet.balanceError ? "unavailable" : wallet.balances ? sol(wallet.balances.solLamports.toString()) ?? "unavailable" : "Reading";
  const musdcFigure = wallet.balanceError ? "unavailable" : !wallet.balances ? "Reading" : wallet.balances.musdcMicro === null ? "No mUSDC account" : musdc(wallet.balances.musdcMicro) ?? "unavailable";
  return (
    <>
      <h1 className="text-4xl font-medium tracking-tight">{wallet.session?.kind === "guest" ? "The guest key is in this browser" : "Phantom is connected"}</h1>
      <p className="mt-3 break-all font-mono text-xs text-muted">{wallet.session?.publicKey}</p>
      <dl className="mt-8 space-y-5">
        <div><dt className="text-sm text-muted">SOL</dt><dd className="break-all font-mono text-4xl tracking-tight">{solFigure}</dd></div>
        <div><dt className="text-sm text-muted">mUSDC</dt><dd className="break-all font-mono text-4xl tracking-tight">{musdcFigure}</dd></div>
      </dl>
      <p className="mt-3 text-sm text-muted" role="status">
        {wallet.balances ? `SOL ${solReady ? "available" : "needed for transaction fees"} · mUSDC ${collateralReady ? "available" : "needed for collateral"}` : wallet.balanceError ?? "Checking Devnet balances."}
      </p>
      {wallet.funding?.message ? <p className="mt-4 text-sm text-held">{wallet.funding.message}</p> : null}
      {!solReady ? <a href="https://faucet.solana.com/" target="_blank" rel="noreferrer" className="mt-3 inline-block text-sm text-rule">Open Solana Devnet faucet</a> : null}
      {address ? <button type="button" className="ml-3 text-sm text-rule" onClick={async () => {
        try { await navigator.clipboard.writeText(address); setCopyStatus("Wallet address copied."); }
        catch { setCopyStatus("Copy the wallet address above."); }
      }}>Copy wallet address</button> : null}
      {copyStatus ? <p role="status" className="text-sm text-muted">{copyStatus}</p> : null}
      {wallet.fundingRetryIn > 0 ? <p className="mt-2 text-sm text-muted">Retry funding in {wallet.fundingRetryIn} seconds.</p> : null}
      <Link href={review} className={`${action} mt-8 inline-block text-center`}>Continue</Link>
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

function reviewHref(from: string): string {
  const match = from.match(/^\/size\/([^/?]+)/);
  const budget = new URL(from, "http://127.0.0.1").searchParams.get("budget");
  if (from.startsWith("/review?")) return from;
  if (!match) return from;
  const query = new URLSearchParams({ group: decodeURIComponent(match[1] ?? "") });
  if (budget && /^\d+$/.test(budget)) query.set("budget", budget);
  return `/review?${query}`;
}
