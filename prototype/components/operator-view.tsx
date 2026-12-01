"use client";

import { Shell } from "@/components/shell";
import { usePrototype } from "@/components/prototype-state";

const card = "panel rounded-2xl p-5";

const categories = ["Operator test", "Guided demo", "Independent", "Unclassified"];

export function OperatorView() {
  const { approved, approveHarbour } = usePrototype();
  return (
    <Shell current="Help" step="start">
      <h1 className="text-4xl font-medium tracking-tight">Approve Harbour for the board</h1>
      <section className={`${card} mt-5 max-w-xl`}>
        <p className="font-mono text-sm">{approved ? "Approved" : "Candidate"}</p>
        <button type="button" className="mt-4 rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper" onClick={() => approveHarbour()}>
          {approved ? "Approved" : "Approve"}
        </button>
        {approved ? (
          <div className="mt-4 border-t border-line pt-4">
            <p>Audit row</p>
            <p className="mt-1 font-mono text-xs text-muted">Operator · simulated time</p>
          </div>
        ) : null}
        <p className="mt-4 text-sm text-muted">The public scanner can show an approved market. Trading stays off.</p>
      </section>

      <section className={`${card} mt-3 max-w-xl`}>
        <h2 className="text-sm font-medium">Readiness</h2>
        <dl className="mt-3 space-y-3 text-sm">
          <div className="flex justify-between gap-4">
            <dt>Read-only health</dt>
            <dd>Pass</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt>Trading ready</dt>
            <dd className="font-mono text-short">no</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt>Claims ready</dt>
            <dd className="font-mono text-short">no</dd>
          </div>
        </dl>
        <p className="mt-3 text-xs text-muted">Release gates remain listed. A passing read is not permission to trade or claim.</p>
      </section>

      <section className={`${card} mt-3 max-w-xl`}>
        <h2 className="text-sm font-medium">Receipts by category</h2>
        <ul className="mt-3 space-y-2 font-mono text-sm">
          {categories.map((name) => (
            <li key={name} className="border-t border-line py-2">
              {name}
            </li>
          ))}
        </ul>
        <p className="mt-3 text-sm text-muted">Funding is not trading volume.</p>
        <p className="mt-2 text-sm text-held">Coverage capped</p>
      </section>
    </Shell>
  );
}
