"use client";

import Link from "next/link";
import { Shell } from "@/components/shell";
import { usePrototype } from "@/components/prototype-state";
import { formatMicro, harbourAt } from "@/lib/sizing";

const action = "rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper";
const quiet = "rounded-2xl border border-line px-4 py-3 text-sm text-muted disabled:cursor-not-allowed disabled:opacity-40";

export function RecoverView() {
  const { legs, budget, reconcileLeg } = usePrototype();
  const sized = harbourAt(budget);
  const north = sized.rows[0]!;
  const matches = legs.north === "reconciled" && legs.east === "unknown";

  return (
    <Shell current="Positions" step="rehearse">
      <div className="max-w-xl">
        {matches ? (
          <>
            <h1 className="text-4xl font-medium tracking-tight">East did not confirm</h1>
            <p className="mt-6 font-mono text-5xl tracking-tight">{formatMicro(north.spend)}</p>
            <p className="mt-2 text-sm text-muted">Spent on North. Unspent plan {formatMicro(budget - north.spend)}. NO held {formatMicro(north.expected)}. Realized stays blank.</p>
            <div className="mt-6">
              <Row name="North" state="Filled" />
              <Row name="East" state="Unknown" held />
              <Row name="West" state="Unfilled" />
            </div>
            <button type="button" className={`${action} mt-6`} onClick={() => reconcileLeg("east")}>
              Reconcile the recorded signature
            </button>
          </>
        ) : (
          <>
            <h1 className="text-4xl font-medium tracking-tight">Nothing to recover</h1>
            <p className="mt-3 max-w-md text-sm leading-6 text-muted">
              East’s signature is not missing. This page is for that interruption, and it does not invent a spent amount.
            </p>
            <Link href="/positions" className={`${action} mt-6 inline-block`}>
              Back to the basket
            </Link>
          </>
        )}
        <div className="mt-8 flex flex-wrap gap-2">
          <Link href="/positions" className={quiet}>
            Stop
          </Link>
          <Link href="/positions" className={quiet}>
            Monitor
          </Link>
          <button type="button" className={quiet} disabled>
            Complete
          </button>
          <button type="button" className={quiet} disabled>
            Reduce
          </button>
        </div>
        <p className="mt-3 text-sm text-muted">Complete and reduce stay unavailable. A submitted transaction is not cancelled.</p>
      </div>
    </Shell>
  );
}

function Row({ name, state, held = false }: { name: string; state: string; held?: boolean }) {
  return (
    <div className="flex items-baseline justify-between border-t border-line py-3 first:border-t-0">
      <span>{name}</span>
      <span className={`font-mono text-sm ${held ? "text-held" : ""}`}>{state}</span>
    </div>
  );
}
