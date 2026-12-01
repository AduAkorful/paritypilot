"use client";

import Link from "next/link";
import { useState } from "react";
import { Shell } from "@/components/shell";
import { usePrototype } from "@/components/prototype-state";

const card = "panel rounded-[28px] px-6 py-6";
const action = "w-full rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper";

export function WalletView({ from }: { from: string }) {
  const {
    wallet,
    chooseGuest,
    forgetGuest,
    setRefused,
    markPhantomMissing,
    requestFunds,
    failBalances,
    readBalances,
  } = usePrototype();
  const [explain, setExplain] = useState(false);
  const locked = wallet.refused;

  return (
    <Shell current="Wallet" step="key">
      <div className="mx-auto w-full max-w-md">
        {locked ? (
          <>
            <h1 className="text-4xl font-medium tracking-tight">The network refused</h1>
            <dl className="mt-8 space-y-4 font-mono text-3xl">
              <div className="flex items-baseline justify-between gap-4">
                <dt className="text-base text-muted">SOL</dt>
                <dd>—</dd>
              </div>
              <div className="flex items-baseline justify-between gap-4">
                <dt className="text-base text-muted">mUSDC</dt>
                <dd>—</dd>
              </div>
            </dl>
            <p className="mt-4 text-sm text-muted">A guest key and Phantom do not get around the lock. Balance reads and the faucet do not run.</p>
            <button type="button" className={`${action} mt-6`} onClick={() => setRefused(false)}>
              Restore the network
            </button>
          </>
        ) : wallet.kind === "guest" ? (
          <GuestBody />
        ) : (
          <>
            <h1 className="text-4xl font-medium tracking-tight">Keep a key in this browser</h1>
            <section className={`${card} mt-6`}>
              <h2 className="text-lg">Guest key</h2>
              <p className="mt-2 text-sm leading-6 text-muted">
                The rehearsal signs with this key. The secret stays in this browser. The server cannot restore it. Balances start at zero. Devnet test assets have no monetary value.
              </p>
              {explain ? (
                <button type="button" className={`${action} mt-5`} onClick={() => chooseGuest()}>
                  Create the guest key
                </button>
              ) : (
                <button type="button" className={`${action} mt-5`} onClick={() => setExplain(true)}>
                  Use a guest key
                </button>
              )}
            </section>
            {wallet.forgotten ? <p className="mt-4 text-sm text-muted">The guest key in this browser is gone.</p> : null}
            <div className="mt-6 flex flex-col gap-3 text-sm">
              <Link href="/scanner" className="text-muted">
                Look at the board without a key
              </Link>
              <button type="button" className="text-left text-muted" onClick={() => markPhantomMissing()}>
                Try Phantom
              </button>
              {wallet.phantomMissing ? <p>Phantom is missing. No address appeared. The previous session is unchanged.</p> : null}
            </div>
          </>
        )}

        <div className="mt-8 flex flex-wrap gap-4 text-sm">
          <Link href={from} className="text-rule">
            Back to the size
          </Link>
          {wallet.kind === "guest" && !locked ? (
            <button type="button" className="text-muted" onClick={() => forgetGuest()}>
              Forget this guest
            </button>
          ) : null}
          {!locked ? (
            <button type="button" className="text-muted" onClick={() => setRefused(true)}>
              Preview a refused network
            </button>
          ) : null}
        </div>
      </div>
      <GuestActions hidden={wallet.kind !== "guest" || locked} requestFunds={requestFunds} failBalances={failBalances} readBalances={readBalances} faucet={wallet.faucet} balances={wallet.balances} />
    </Shell>
  );
}

function GuestBody() {
  const { wallet } = usePrototype();
  const unavailable = wallet.balances === "unavailable";
  const figure = unavailable ? "unavailable" : "0.000000";
  return (
    <>
      <h1 className="text-4xl font-medium tracking-tight">The guest key is in this browser</h1>
      <dl className="mt-8 space-y-5">
        <div>
          <dt className="text-sm text-muted">SOL</dt>
          <dd className="font-mono text-4xl tracking-tight">{figure}</dd>
        </div>
        <div>
          <dt className="text-sm text-muted">mUSDC</dt>
          <dd className="font-mono text-4xl tracking-tight">{figure}</dd>
        </div>
      </dl>
      {wallet.faucet === "waiting" ? (
        <p className="mt-4 text-sm text-held">Waiting on the faucet. The balances stay at the last read.</p>
      ) : null}
      <Link href="/review" className={`${action} mt-8 inline-block text-center`}>
        Continue to the rehearsal
      </Link>
    </>
  );
}

function GuestActions({
  hidden,
  requestFunds,
  failBalances,
  readBalances,
  faucet,
  balances,
}: {
  hidden: boolean;
  requestFunds: () => void;
  failBalances: () => void;
  readBalances: () => void;
  faucet: "idle" | "waiting";
  balances: "read" | "unavailable";
}) {
  if (hidden) return null;
  return (
    <details className="mx-auto mt-6 w-full max-w-md text-sm text-muted">
      <summary className="cursor-pointer">Preview a faucet wait or a failed read</summary>
      <p className="mt-3">These do not fund a live wallet, and they do not change the rehearsal.</p>
      <div className="mt-3 grid gap-2">
        <button type="button" className="rounded-2xl border border-line px-4 py-3 text-left text-ink" onClick={requestFunds}>
          {faucet === "waiting" ? "Faucet is waiting" : "Request test funds"}
        </button>
        <button type="button" className="rounded-2xl border border-line px-4 py-3 text-left text-ink" onClick={balances === "unavailable" ? readBalances : failBalances}>
          {balances === "unavailable" ? "Read balances again" : "Preview a failed read"}
        </button>
      </div>
    </details>
  );
}
