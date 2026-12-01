"use client";

import Link from "next/link";
import { Shell } from "@/components/shell";
import { usePrototype } from "@/components/prototype-state";
import { legs, quote } from "@/lib/demo";
import { formatMicro, harbourAt } from "@/lib/sizing";

const card = "panel rounded-2xl p-4";

export function PositionsView() {
  const { legs: states, budget, ending } = usePrototype();
  const sized = harbourAt(budget);
  const interrupted = states.north === "reconciled" && states.east !== "reconciled";
  const empty = states.north === "ready" && states.east === "ready" && states.west === "ready" && ending === "none";

  return (
    <Shell current="Positions" step="basket">
      {ending === "receipt" ? <Receipt sized={sized} budget={budget} /> : null}
      {ending === "cancelled" ? <Cancelled sized={sized} /> : null}
      {ending === "none" && interrupted ? <Interrupted sized={sized} budget={budget} /> : null}
      {ending === "none" && !interrupted && !empty ? (
        <section className="max-w-xl">
          <p className="text-sm text-muted">This basket</p>
          <h1 className="mt-1 text-2xl font-medium">Harbour is not finished</h1>
          <p className="mt-2 text-sm text-muted">The legs are underway. This page waits for the receipt, so there is no total yet.</p>
          <Link href="/progress" className="mt-4 inline-block text-sm text-rule">
            Leg progress
          </Link>
        </section>
      ) : null}
      {empty ? (
        <section className="max-w-xl">
          <p className="font-mono text-6xl tracking-tight text-muted">Empty</p>
          <h1 className="mt-4 text-3xl font-medium tracking-tight">Your Harbour basket</h1>
          <p className="mt-3 max-w-md text-sm leading-6 text-muted">
            It shows up here after you size Harbour, approve North, East, and West, and record the claim.
          </p>
          <Link href="/size/harbour" className="mt-6 inline-block rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper">
            Choose the size
          </Link>
        </section>
      ) : null}
      {ending === "pending" || ending === "claimable" ? (
        <p className="max-w-xl text-sm text-muted">
          Settlement is open. <Link href="/settle" className="text-rule">Continue</Link>
        </p>
      ) : null}
      <details className="mt-10 max-w-xl text-sm text-muted">
        <summary className="cursor-pointer">Dock is a different position on this wallet</summary>
        <Dock />
      </details>
    </Shell>
  );
}

function Receipt({ sized, budget }: { sized: ReturnType<typeof harbourAt>; budget: bigint }) {
  const received = [sized.rows[0]!.expected, 0n, sized.rows[2]!.expected];
  const total = received[0]! + received[2]!;
  const realized = total - budget;
  return (
    <>
      <h1 className="text-2xl font-medium">Harbour, after East won</h1>
      <p className="mt-1 text-sm text-muted">This is one basket. It is not a total for the whole wallet.</p>
      <div className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Spent" value={formatMicro(budget)} note="mUSDC" />
        <Stat label="Received" value={formatMicro(total)} note="mUSDC" />
        <Stat label="Realized" value={formatMicro(realized, "plus")} note="receipt, not the quote" />
        <Stat label="Protected quote" value={formatMicro(sized.protected, "plus")} note="mUSDC · stays the quote" surplus />
      </div>
      <article className={`${card} mt-3`}>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2>Harbour</h2>
          <p className="font-mono text-[11px] text-muted">Complete · three claims reconciled</p>
        </div>
        <table className="mt-3 w-full text-left text-sm">
          <caption className="sr-only">Harbour claim receipts</caption>
          <thead className="font-mono text-[11px] text-muted">
            <tr>
              <th className="py-2 font-normal">Leg</th>
              <th className="py-2 text-right font-normal">NO filled</th>
              <th className="py-2 text-right font-normal">mUSDC received</th>
            </tr>
          </thead>
          <tbody className="font-mono">
            {legs.map((leg, index) => (
              <tr key={leg.name} className="border-t border-line">
                <th className="py-3 text-left font-sans text-sm font-normal">{leg.name}</th>
                <td className="py-3 text-right">{formatMicro(sized.rows[index]!.expected)}</td>
                <td className="py-3 text-right">{formatMicro(received[index]!)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="border-t border-line pt-3 text-sm text-muted">
          FIFO attributes the whole {formatMicro(total)} mUSDC to this basket. YES on this basket stays 0.000000. Network fees were {quote.solThree} SOL for the three buys and {quote.solThree} SOL for the three claims.
        </p>
        <div className="mt-4 flex flex-wrap gap-4 text-sm">
          <Link href="/activity" className="text-rule">
            Activity
          </Link>
          <Link href="/inbox" className="text-rule">
            Inbox
          </Link>
        </div>
      </article>
    </>
  );
}

function Cancelled({ sized }: { sized: ReturnType<typeof harbourAt> }) {
  return (
    <section className="max-w-xl">
      <p className="text-sm text-held">Cancelled</p>
      <h1 className="mt-1 text-2xl font-medium">Cancellation floor</h1>
      <p className="mt-4 font-mono text-5xl tracking-tight">{formatMicro(sized.cancellation)}</p>
      <p className="mt-3 text-sm text-muted">Labelled cancellation. The hundred line is not reused.</p>
    </section>
  );
}

function Interrupted({ sized, budget }: { sized: ReturnType<typeof harbourAt>; budget: bigint }) {
  const north = sized.rows[0]!;
  return (
    <section>
      <p className="text-sm text-rule">This basket</p>
      <h1 className="mt-1 text-2xl font-medium">North filled. The basket did not.</h1>
      <p className="mt-1 text-sm text-muted">Spent so far is North only. Realized stays blank until a receipt exists.</p>
      <div className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Plan" value={formatMicro(budget)} note="mUSDC" />
        <Stat label="Spent so far" value={formatMicro(north.spend)} note="North only" />
        <Stat label="Realized" value="—" note="Blank until a receipt exists" />
        <Stat label="Protected quote" value={formatMicro(sized.protected, "plus")} note="mUSDC · stays the quote" surplus />
      </div>
      <p className="mt-3 text-sm text-muted">Unspent plan {formatMicro(budget - north.spend)}. NO held {formatMicro(north.expected)}.</p>
      <Link href="/recover" className="mt-4 inline-block text-sm text-rule">
        Recovery
      </Link>
    </section>
  );
}

function Stat({ label, value, note, surplus = false }: { label: string; value: string; note: string; surplus?: boolean }) {
  return (
    <article className={card}>
      <p className="text-xs text-muted">{label}</p>
      <p className={`mt-2 font-mono text-2xl ${surplus ? "text-surplus" : ""}`}>{value}</p>
      <p className="text-[11px] text-muted">{note}</p>
    </article>
  );
}

function Dock() {
  return (
    <section className={`${card} mt-4`}>
      <h2 className="text-lg text-ink">Dock</h2>
      <p className="mt-2 text-sm text-muted">This liquidity position is not the Harbour basket. Fees and a withdrawal value are unavailable, so they are not shown as zero.</p>
      <p className="mt-3 font-mono text-4xl">80.000000</p>
      <p className="text-xs text-muted">mUSDC deposited</p>
      <p className="mt-4 font-mono text-sm">12.5000% share</p>
      <p className="mt-2 font-mono text-sm">Excess NO 20.000000</p>
      <p className="mt-2 font-mono text-sm text-muted">Excess YES 0.000000</p>
      <div className="mt-4 space-y-1 border-t border-line pt-3 text-sm text-held">
        <p>Fees unavailable</p>
        <p>Residual value unavailable</p>
        <p>Withdrawal value unavailable</p>
      </div>
      <div className="mt-4 grid gap-2 border-t border-line pt-3 text-sm sm:grid-cols-3">
        <p>Positions found</p>
        <p className="text-muted">Accounts absent</p>
        <p className="text-held">Reads unavailable</p>
      </div>
      <p className="mt-3 text-sm text-muted">This page did not scan the next page. That catalog is not this one.</p>
    </section>
  );
}
