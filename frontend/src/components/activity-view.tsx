"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { sol, usdMicro } from "@/lib/money";
import { backendUrl } from "@/lib/backend";
import { useLoad } from "@/lib/load";
import { usePurpose } from "@/lib/purpose";
import { useSampleMarketLabels } from "@/lib/sample-mode";
import { readWalletActivity } from "@/wallet/portfolio-client";
import { readScannerCatalog } from "@/scanner/client";
import { filterActivity, shortenMarket, type ActivityFilter } from "@/wallet/activity-presentation";

const filters: Array<{ id: ActivityFilter; label: string }> = [
  { id: "all", label: "All" }, { id: "buys", label: "Buys" }, { id: "recovery", label: "Sold back" },
  { id: "claims", label: "Claims" }, { id: "pending", label: "Pending" },
];

/**
 * The wallet's receipts and unconfirmed transactions, shown as the Activity section of Portfolio.
 * The parent renders it only once the wallet gate has cleared, and keys it by wallet.
 */
export function WalletActivity() {
  const [cursor, setCursor] = useState<string>();
  const [filter, setFilter] = useState<ActivityFilter>("all");
  const activity = usePurpose("portfolio", `activity:${cursor ?? ""}`, session => readWalletActivity(session, cursor));
  const configured = backendUrl();
  const catalog = useLoad(configured.ok ? "activity-market-labels" : null, signal => {
    if (!configured.ok) throw new Error(configured.reason);
    return readScannerCatalog({ backend: configured.origin, signal });
  });
  const section = useRef<HTMLElement>(null);
  // The section mounts after the wallet is read, later than the browser's own jump to #activity.
  useEffect(() => {
    if (window.location.hash === "#activity") section.current?.scrollIntoView();
  }, []);
  const data = activity.state.phase === "ready" ? activity.state.data : null;
  const visible = data ? filterActivity(data.entries, data.unresolvedAttempts, filter) : null;
  const sampleLabels = useSampleMarketLabels();
  const marketLabel = (address: string) => {
    if (sampleLabels?.[address]) return sampleLabels[address];
    if (catalog.phase === "ready") {
      for (const market of catalog.data.groups) {
        const legIndex = market.legAddresses.indexOf(address);
        if (legIndex >= 0) return `${market.name} · ${market.outcomeLabels[legIndex] ?? `Outcome ${legIndex + 1}`}`;
      }
    }
    return shortenMarket(address);
  };
  const nothingYet = data !== null && data.entries.length === 0 && data.unresolvedAttempts.length === 0;
  return (
    <section id="activity" ref={section} className="pf-activity" aria-labelledby="pf-activity-title">
      <h2 className="sec" id="pf-activity-title">Activity</h2>
      <div className="pf-bar">
        <p className="pf-fine">Verified receipts, and transactions whose status is still being checked.</p>
        {data && !nothingYet ? (
          <div className="pf-scroll">
            <div className="segctl" role="group" aria-label="Filter loaded activity">
              {filters.map(item => <button key={item.id} type="button" aria-pressed={filter === item.id} onClick={() => setFilter(item.id)}>{item.label}</button>)}
            </div>
          </div>
        ) : null}
      </div>
      {activity.gate && activity.message ? <p className="card pf-quiet">{activity.message}</p> : null}
      {activity.state.phase === "loading" ? <div className="card skel pf-skel-card" role="status" aria-label="Reading activity"><i style={{ width: "40%" }} /><i style={{ width: "75%" }} /><i style={{ width: "55%" }} /></div> : null}
      {activity.state.phase === "error" ? <div className="banner bad pf-banner" role="status"><b>Activity could not be loaded.</b><span>{activity.state.message}</span></div> : null}
      {nothingYet ? <p className="card pf-quiet">No confirmed transactions yet for this wallet.</p> : null}
      {data && !nothingYet ? (
        <>
          {visible && visible.entries.length === 0 && visible.pending.length === 0 ? <p className="card pf-quiet">No loaded activity matches this filter.</p> : (
            <ul className="card pf-acts">
              {visible?.pending.map(attempt => (
                <li key={attempt.id}>
                  <div className="pf-row">
                    <span><b>{attempt.kind === "claim" ? "Claim" : "Transaction"}</b> <span className="chip warn">{attempt.state.replaceAll("_", " ")}</span></span>
                    <span className="pf-links">
                      {attempt.basketId ? <Link href={`/basket/${attempt.basketId}`} className="rcpt">Open basket</Link> : null}
                      {attempt.kind === "claim" && attempt.group ? <Link href={`/settle?group=${attempt.group}&market=${attempt.market}&leg=${attempt.legIndex}`} className="rcpt">Open claim</Link> : null}
                    </span>
                  </div>
                  <p className="pf-fine">{marketLabel(attempt.market)} · Waiting for the transaction status to be confirmed.</p>
                  <a className="pf-sig num" href={`https://explorer.solana.com/tx/${attempt.signature}?cluster=devnet`}>{attempt.signature}</a>
                </li>
              ))}
              {visible?.entries.map(entry => {
                const fee = entry.evidence === "verified" ? sol(entry.walletFeeLamports) : null;
                const markets = entry.markets.map(marketLabel);
                const action = entry.claim ? "Claim" : entry.trade?.kind === "buy" ? "Buy" : entry.trade?.kind === "sell" ? "Sold back" : "Transaction";
                const amount = entry.evidence === "verified" && (entry.claim || entry.trade) ? usdMicro(entry.claim?.collateralMicro ?? entry.trade?.collateralMicro ?? null) : null;
                return (
                  <li key={entry.signature}>
                    <div className="pf-row">
                      <span><b>{action}</b> <span className={`chip${entry.outcome === "success" ? " good" : entry.outcome === "failed" ? " warn" : ""}`}>{entry.outcome === "success" ? "Succeeded" : entry.outcome === "failed" ? "Failed" : "Outcome unavailable"}</span></span>
                      {amount ? <b className="num">{amount}</b> : null}
                    </div>
                    <p className="pf-fine">{markets.slice(0, 2).join(" · ") || "Market unavailable"}{markets.length > 2 ? ` · +${markets.length - 2} more` : ""} · {entry.evidence === "verified" ? "Verified" : "Evidence incomplete"} · Slot {entry.slot}</p>
                    <details className="pf-receipt">
                      <summary>Receipt details</summary>
                      <dl className="pf-pairs">
                        <div><dt>Network fee</dt><dd className="num">{fee ? `${fee} SOL` : "Unavailable"}</dd></div>
                        <div><dt>Transaction position</dt><dd className="num">Slot {entry.slot} · transaction {entry.transactionIndex}</dd></div>
                        <div className="pf-wide"><dt>Markets</dt><dd>{markets.join(" · ") || "Unavailable"}</dd></div>
                        <div className="pf-wide"><dt>Full signature</dt><dd className="pf-sig num">{entry.signature}</dd></div>
                      </dl>
                      <a href={entry.explorerUrl} className="rcpt">View receipt on the explorer ↗</a>
                    </details>
                  </li>
                );
              })}
            </ul>
          )}
          <p className="pf-fine">Filters apply to the receipts and attempts loaded on this page.</p>
        </>
      ) : null}
      {data?.nextCursor || cursor ? (
        <div className="pf-pages">
          {data?.nextCursor ? <button type="button" className="btn btn-ghost btn-sm" onClick={() => setCursor(data.nextCursor ?? undefined)}>Older receipts</button> : null}
          {cursor ? <button type="button" className="btn btn-ghost btn-sm" onClick={() => setCursor(undefined)}>Newest receipts</button> : null}
        </div>
      ) : null}
      {data?.historyIncomplete ? <p className="pf-fine">History is incomplete. An empty fee is not zero.</p> : null}
    </section>
  );
}
