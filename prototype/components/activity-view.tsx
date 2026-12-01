"use client";

import Link from "next/link";
import { useState } from "react";
import { Shell } from "@/components/shell";
import { usePrototype } from "@/components/prototype-state";
import { formatMicro, harbourAt } from "@/lib/sizing";

export function ActivityView() {
  const { ending, budget, legs } = usePrototype();
  const [conflict, setConflict] = useState(false);
  const fee = formatMicro(harbourAt(budget).rows[0]!.fee);
  const hasReceipt = ending === "receipt" || legs.north === "reconciled";

  return (
    <Shell
      current="Positions"
      step="basket"
      notice="This is the fee on North’s filled leg. It is shown only when the stored evidence agrees. If the evidence conflicts, the number is withheld."
    >
      <h1 className="text-4xl font-medium tracking-tight">North’s fee</h1>
      {hasReceipt ? (
        <section className="mt-6 max-w-xl">
          {conflict ? (
            <>
              <p className="font-mono text-5xl tracking-tight text-held">Withheld</p>
              <p className="mt-3 text-sm text-muted">The stored evidence does not agree, so the fee is not shown as a number.</p>
            </>
          ) : (
            <>
              <p className="font-mono text-5xl tracking-tight">{fee}</p>
              <p className="mt-3 text-sm text-muted">mUSDC. North’s protocol fee. The network fee is separate, in SOL.</p>
            </>
          )}
          <button type="button" className="mt-4 text-sm text-rule" onClick={() => setConflict((current) => !current)}>
            {conflict ? "Evidence agrees" : "Evidence disagrees"}
          </button>
          <div>
            <Link href="/positions" className="mt-4 inline-block text-sm text-rule">
              Back to the basket
            </Link>
          </div>
        </section>
      ) : (
        <p className="mt-4 max-w-xl text-sm text-muted">No finalized signature is on this rehearsal yet. An unknown signature would stay listed here, not become zero.</p>
      )}
    </Shell>
  );
}
