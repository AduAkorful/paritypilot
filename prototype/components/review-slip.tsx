"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Shell } from "@/components/shell";
import { usePrototype } from "@/components/prototype-state";
import { quote } from "@/lib/demo";
import { formatMicro, harbourAt } from "@/lib/sizing";

const action = "mt-4 w-full rounded-2xl bg-ink px-4 py-3.5 text-sm font-medium text-paper";
const quiet = "mt-4 w-full rounded-2xl border border-line px-4 py-3.5 text-sm text-muted";

export function ReviewSlip() {
  const router = useRouter();
  const { budget, life, refresh, wallet, legs, acknowledged, setAcknowledged, submitLeg, ending } = usePrototype();
  const expired = life.harbour === "expired";
  const sized = harbourAt(budget);
  const started = legs.north !== "ready" || legs.east !== "ready" || legs.west !== "ready";

  return (
    <Shell current="Review" step="rehearse">
      <div className="panel mx-auto w-full max-w-md rounded-[28px] px-6 py-6">
        <p className="text-sm text-held">Public trading is off. This approval is a rehearsal.</p>
        {wallet.kind !== "guest" && !started ? (
          <>
            <h1 className="mt-4 text-3xl font-medium tracking-tight">A guest key comes first</h1>
            <p className="mt-3 text-sm leading-6 text-muted">
              The rehearsal signs one leg at a time. The size you chose stays where you left it, and nothing is signed yet.
            </p>
            <Link href="/wallet?from=/review" className={`${action} inline-block text-center`}>
              Create a guest key
            </Link>
          </>
        ) : (
          <>
            <h1 className="mt-4 text-3xl font-medium tracking-tight">{started ? "North is already underway" : "Approve North only"}</h1>
            <p className="mt-6 text-sm text-muted">You spend at most</p>
            {expired ? (
              <p className="mt-1 font-mono text-4xl text-held">Quote expired</p>
            ) : (
              <p className="mt-1 font-mono text-5xl tracking-tight">{formatMicro(budget)}</p>
            )}
            {expired ? (
              <p className="mt-4 text-sm text-muted">Spend and surplus are withheld. Nothing here is zero.</p>
            ) : (
              <>
                <ol className="mt-6">
                  {sized.rows.map((leg, index) => {
                    const now = index === 0;
                    return (
                      <li key={leg.name} className={`border-t border-line py-3 ${now ? "" : "text-muted"}`}>
                        <div className="flex items-baseline justify-between gap-4">
                          <span>
                            <span className="font-mono text-[11px]">{index + 1}</span> {leg.name}
                          </span>
                          <span className="font-mono">{formatMicro(leg.spend)}</span>
                        </div>
                        <p className="mt-1 text-xs">{now ? (started ? "Already in progress" : "This signature") : "After the previous leg reconciles"}</p>
                      </li>
                    );
                  })}
                </ol>
                <dl className="mt-2 space-y-2 border-t border-line pt-4 font-mono text-sm">
                  <div className="flex justify-between gap-4">
                    <dt className="text-muted">Protected surplus</dt>
                    <dd className="text-surplus">{formatMicro(sized.protected, "plus")}</dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt className="text-muted">Optimistic surplus</dt>
                    <dd>{formatMicro(sized.optimistic, "plus")}</dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt className="text-muted">Network fee</dt>
                    <dd>{quote.solThree} SOL</dd>
                  </div>
                </dl>
              </>
            )}
            {expired ? (
              <button type="button" className={action} onClick={() => refresh("harbour")}>
                Refresh quote
              </button>
            ) : started ? (
              <Link href="/progress" className={`${action} inline-block text-center`}>
                Leg progress
              </Link>
            ) : (
              <>
                <label className="mt-6 flex items-start gap-3 text-sm text-muted">
                  <input
                    type="checkbox"
                    checked={acknowledged}
                    onChange={(event) => setAcknowledged(event.target.checked)}
                    className="mt-1"
                  />
                  <span>I understand a manual basket can fill one leg and leave the others unfilled.</span>
                </label>
                <button
                  type="button"
                  className={acknowledged ? action : quiet}
                  onClick={() => {
                    if (!acknowledged || expired) return;
                    submitLeg("north");
                    router.push("/progress");
                  }}
                >
                  Approve North only
                </button>
                <p className="mt-3 text-xs text-muted">
                  {acknowledged
                    ? "East and West each need their own approval after North reconciles. SOL is outside the mUSDC surplus."
                    : "Tick the checkbox. Until then, North stays unapproved."}
                </p>
              </>
            )}
            {ending === "receipt" ? (
              <p className="mt-3 text-xs text-muted">
                This rehearsal already has a receipt. <Link href="/positions" className="text-rule">Positions</Link>
              </p>
            ) : null}
          </>
        )}
      </div>
    </Shell>
  );
}
