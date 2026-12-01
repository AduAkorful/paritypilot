"use client";

import Link from "next/link";
import { Shell } from "@/components/shell";
import { usePrototype } from "@/components/prototype-state";
import { formatMicro, harbourAt } from "@/lib/sizing";

const card = "panel rounded-2xl p-5";
const action = "rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper";
const quiet = "rounded-2xl border border-line px-4 py-3 text-sm";

export function SettleView() {
  const { legs, ending, setEnding, budget } = usePrototype();
  const ready = legs.north === "reconciled" && legs.east === "reconciled" && legs.west === "reconciled";
  const sized = harbourAt(budget);

  return (
    <Shell
      current="Positions"
      step="basket"
      notice="Settlement comes after all three legs reconcile. A claim covers the wallet’s full YES and NO on each leg, not a slice of this basket. Public claim sending stays off, so these buttons only record the rehearsal."
    >
      {!ready && ending === "none" ? (
        <section className="max-w-xl">
          <h1 className="text-4xl font-medium tracking-tight">Settlement waits</h1>
          <p className="mt-2 text-sm text-muted">The three legs are not all reconciled. A claim is not offered early.</p>
          <Link href="/progress" className="mt-4 inline-block text-sm text-rule">
            Leg progress
          </Link>
        </section>
      ) : (
        <section className={`${card} max-w-xl`}>
          {ending === "pending" || (ready && ending === "none") ? (
            <>
              <p className="text-sm text-held">Pending resolution</p>
              <h1 className="mt-2 text-4xl font-medium tracking-tight">Harbour</h1>
              <p className="mt-2 text-sm text-muted">Expired and unresolved. No claim is offered.</p>
              <ul className="mt-4 text-sm">
                <li className="border-t border-line py-3">North · open</li>
                <li className="border-t border-line py-3">East · open</li>
                <li className="border-t border-line py-3">West · open</li>
              </ul>
              <button type="button" className={`${action} mt-4`} onClick={() => setEnding("claimable")}>
                East won and finalized
              </button>
            </>
          ) : null}
          {ending === "claimable" ? (
            <>
              <p className="text-sm text-rule">East won, finalized</p>
              <h1 className="mt-2 text-4xl font-medium tracking-tight">Claim the full balance</h1>
              <p className="mt-3 text-sm">The wallet’s full YES and NO on each leg, not this basket’s slice.</p>
              <p className="mt-2 text-sm text-muted">Public claim sending stays off. These three claims exist only inside the rehearsal.</p>
              <div className="mt-5 flex flex-wrap gap-2">
                <button type="button" className={action} onClick={() => setEnding("receipt")}>
                  Record the three claims
                </button>
                <button type="button" className={quiet} onClick={() => setEnding("cancelled")}>
                  Cancellation ending
                </button>
              </div>
            </>
          ) : null}
          {ending === "receipt" ? (
            <>
              <p className="text-sm text-rule">FIFO</p>
              <h1 className="mt-2 text-4xl font-medium tracking-tight">This basket</h1>
              <p className="mt-4 font-mono text-4xl">{formatMicro(sized.rows[0]!.expected + sized.rows[2]!.expected)}</p>
              <p className="mt-2 text-sm text-muted">
                Realized {formatMicro(sized.rows[0]!.expected + sized.rows[2]!.expected - budget, "plus")} in ink. The protected quote stays{" "}
                <span className="text-surplus">{formatMicro(sized.protected, "plus")}</span>.
              </p>
              <p className="mt-3 text-sm">FIFO attributes the whole receipt to this basket.</p>
              <Link href="/positions" className={`${action} mt-5 inline-block`}>
                Positions
              </Link>
            </>
          ) : null}
          {ending === "cancelled" ? (
            <>
              <p className="text-sm text-held">Cancelled</p>
              <h1 className="mt-2 text-4xl font-medium tracking-tight">Cancellation floor</h1>
              <p className="mt-4 font-mono text-5xl">{formatMicro(sized.cancellation)}</p>
              <p className="mt-3 text-sm text-muted">Labelled cancellation. The hundred line is not reused.</p>
              <Link href="/positions" className="mt-5 inline-block text-sm text-rule">
                Positions
              </Link>
            </>
          ) : null}
        </section>
      )}
    </Shell>
  );
}
