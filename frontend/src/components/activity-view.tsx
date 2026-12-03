"use client";

import Link from "next/link";
import { WalletDialogButton } from "@/components/wallet-dialog";
import { useState } from "react";
import { useAppWallet } from "@/components/providers";
import { Shell } from "@/components/shell";
import { musdc, sol } from "@/lib/money";
import { backendUrl } from "@/lib/backend";
import { useLoad } from "@/lib/load";
import { usePurpose } from "@/lib/purpose";
import { readWalletActivity } from "@/wallet/portfolio-client";
import { readScannerCatalog } from "@/scanner/client";
import { filterActivity, shortenMarket, type ActivityFilter } from "@/wallet/activity-presentation";

const filters: Array<{ id: ActivityFilter; label: string }> = [
  { id: "all", label: "All" }, { id: "buys", label: "Buys" }, { id: "recovery", label: "Recovery" },
  { id: "claims", label: "Claims" }, { id: "pending", label: "Pending" },
];

export function ActivityView() {
  const { session } = useAppWallet();
  return <ActivityPages key={`${session?.kind}:${session?.publicKey}`} />;
}

function ActivityPages() {
  const [cursor, setCursor] = useState<string>();
  const [filter, setFilter] = useState<ActivityFilter>("all");
  const activity = usePurpose("portfolio", `activity:${cursor ?? ""}`, session => readWalletActivity(session, cursor));
  const configured = backendUrl();
  const catalog = useLoad(configured.ok ? "activity-market-labels" : null, signal => {
    if (!configured.ok) throw new Error(configured.reason);
    return readScannerCatalog({ backend: configured.origin, signal });
  });
  const visible = activity.state.phase === "ready" ? filterActivity(activity.state.data.entries, activity.state.data.unresolvedAttempts, filter) : null;
  const marketLabel = (address: string) => {
    if (catalog.phase === "ready") {
      for (const market of catalog.data.groups) {
        const legIndex = market.legAddresses.indexOf(address);
        if (legIndex >= 0) return `${market.name} · ${market.outcomeLabels[legIndex] ?? `Leg ${legIndex + 1}`}`;
      }
    }
    return shortenMarket(address);
  };
  return (
    <Shell current="Positions" step="basket">
      <div className="max-w-xl">
        <h1 className="text-4xl font-medium tracking-tight">Activity</h1>
        <p className="mt-3 text-sm text-muted">Verified receipts and transactions awaiting reconciliation.</p>
        <Link href="/positions" className="mt-3 inline-block text-sm text-rule">← Positions</Link>
        {activity.message ? <p className="mt-3 text-sm text-muted">{activity.message}</p> : null}
        {activity.message === "A key comes first." ? <WalletDialogButton className="mt-4 inline-block text-sm text-rule">Open a wallet</WalletDialogButton> : null}
        {activity.state.phase === "loading" ? <p className="mt-4 text-sm text-muted">Reading activity.</p> : null}
        {activity.state.phase === "error" ? <p className="mt-4 text-sm text-held">{activity.state.message}</p> : null}
        {activity.state.phase === "ready" && activity.state.data.entries.length === 0 && activity.state.data.unresolvedAttempts.length === 0 ? (
          <p className="mt-6 font-mono text-2xl text-muted">No finalized signatures in the provided receipt history.</p>
        ) : null}
        {activity.state.phase === "ready" ? (
          <>
          <div className="mt-6 flex flex-wrap gap-2" role="group" aria-label="Filter loaded activity">{filters.map(item => <button key={item.id} type="button" aria-pressed={filter === item.id} onClick={() => setFilter(item.id)} className="rounded-lg border border-line px-3 py-2 text-sm aria-pressed:border-rule aria-pressed:text-rule">{item.label}</button>)}</div>
          <p className="mt-2 text-xs text-muted">Filters apply to the receipts and attempts loaded on this page.</p>
          {visible && visible.entries.length === 0 && visible.pending.length === 0 ? <p className="mt-5 text-sm text-muted">No loaded activity matches this filter.</p> : null}
          <ul className="mt-6">
            {visible?.pending.map((attempt) => (
              <li key={attempt.id} className="mb-3 rounded-2xl border border-held/40 bg-slip p-4">
                <p className="text-held">{attempt.kind === "claim" ? "Claim" : "Transaction"} · {attempt.state.replaceAll("_", " ")}</p>
                <p className="mt-1 text-sm text-muted">{marketLabel(attempt.market)} · Slot unavailable until the attempt is reconciled.</p>
                {attempt.basketId ? <Link href={`/progress?id=${attempt.basketId}`} className="text-rule">Open basket</Link> : null}
                {attempt.kind === "claim" && attempt.group ? <Link href={`/settle?group=${attempt.group}&market=${attempt.market}&leg=${attempt.legIndex}`} className="text-rule">Open claim</Link> : null}
                <a className="mt-2 block break-all font-mono text-xs text-rule" href={`https://explorer.solana.com/tx/${attempt.signature}?cluster=devnet`}>{attempt.signature}</a>
              </li>
            ))}
            {visible?.entries.map((entry) => {
              const fee = entry.evidence === "verified" ? sol(entry.walletFeeLamports) : null;
              const markets = entry.markets.map(marketLabel);
              const action = entry.claim ? "Claim" : entry.trade?.kind === "buy" ? "Buy" : entry.trade?.kind === "sell" ? "Recovery sale" : "Transaction";
              return (
                <li key={entry.signature} className="mb-3 rounded-2xl border border-line bg-slip p-4">
                  <div className="flex flex-wrap justify-between gap-2"><p className="font-medium">{action} · {entry.outcome}</p><p className="text-sm text-muted">{entry.evidence === "verified" ? "Verified" : "Evidence incomplete"} · Slot {entry.slot}</p></div>
                  <p className="mt-2 break-words text-sm text-muted">{markets.slice(0, 2).join(" · ") || "Market unavailable"}{markets.length > 2 ? ` · +${markets.length - 2} more` : ""}</p>
                  {entry.evidence === "verified" && (entry.claim || entry.trade) ? <p className="mt-3 font-mono">{musdc(entry.claim?.collateralMicro ?? entry.trade?.collateralMicro)} mUSDC</p> : null}
                  <details className="mt-3 text-sm"><summary className="cursor-pointer text-rule">Receipt details</summary><dl className="mt-3 space-y-2 text-xs"><div><dt className="text-muted">Network fee</dt><dd>{fee ? `${fee} SOL` : "Unavailable"}</dd></div><div><dt className="text-muted">Full signature</dt><dd className="break-all font-mono">{entry.signature}</dd></div><div><dt className="text-muted">Transaction position</dt><dd>Slot {entry.slot} · transaction {entry.transactionIndex}</dd></div><div><dt className="text-muted">Markets</dt><dd className="break-words">{markets.join(" · ") || "Unavailable"}</dd></div></dl><a href={entry.explorerUrl} className="mt-3 inline-block break-all text-sm text-rule">View receipt ↗</a></details>
                </li>
              );
            })}
          </ul>
          </>
        ) : null}
        {activity.state.phase === "ready" && activity.state.data.nextCursor ? (
          <button type="button" className="mt-4 text-rule" onClick={() => setCursor(activity.state.phase === "ready" ? activity.state.data.nextCursor ?? undefined : undefined)}>Older receipts</button>
        ) : null}
        {cursor ? <button type="button" className="ml-4 text-rule" onClick={() => setCursor(undefined)}>Newest receipts</button> : null}
        {activity.state.phase === "ready" && activity.state.data.historyIncomplete ? <p className="mt-4 text-sm text-muted">History is incomplete. An empty fee is not zero.</p> : null}
      </div>
    </Shell>
  );
}
