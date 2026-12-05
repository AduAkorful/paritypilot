"use client";

import Link from "next/link";
import { backendUrl } from "@/lib/backend";
import { useLoad } from "@/lib/load";
import { usdMicro } from "@/lib/money";
import { hasVerifiedActivity } from "@/lib/parity";
import { readPublicStats } from "@/scanner/client";

/** Counts taken from finalized Devnet transactions. Renders nothing until there is something real to show. */
export function VerifiedStats() {
  const configured = backendUrl();
  const stats = useLoad(configured.ok ? "public-stats" : null, signal => {
    if (!configured.ok) throw new Error(configured.reason);
    return readPublicStats({ backend: configured.origin, signal });
  });
  const data = stats.phase === "ready" && hasVerifiedActivity(stats.data) ? stats.data : null;
  if (!data) return null;
  const latest = data.latestBaskets[0];

  return (
    <section className="ha-proof" aria-labelledby="home-stats-title">
      <div className="ha-proof-head">
        <h2 id="home-stats-title" className="sec">Verified onchain activity</h2>
        <span>Counted from finalized Devnet transactions only</span>
      </div>
      <dl className="card proof">
        <Stat label="Baskets completed" value={data.completedBaskets.toLocaleString("en-US")} />
        <Stat label="Traded through pm-AMM" value={usdMicro(data.tradedMicro) ?? "—"} />
        <Stat label="Claims settled" value={data.claimsSettled.toLocaleString("en-US")} />
        <Stat label="Trading wallets" value={data.walletAddresses.toLocaleString("en-US")} />
      </dl>
      <p className="note">
        {latest ? <>
          Latest basket{latest.name ? ` · ${latest.name}` : ""} · {latest.strategy.toUpperCase()} ·{" "}
          {latest.signatures.map((signature, index) => <span key={signature}>
            <a className="ha-link" href={`https://explorer.solana.com/tx/${signature}?cluster=devnet`} target="_blank" rel="noreferrer">Buy {index + 1} on the explorer ↗</a>{" · "}
          </span>)}
        </> : null}
        <Link href="/parity" className="ha-link">See every market&apos;s gap in the monitor <span aria-hidden="true">→</span></Link>
      </p>
    </section>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return <div>
    <dt>{label}</dt>
    <dd className="fig">{value}</dd>
  </div>;
}
