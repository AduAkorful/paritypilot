"use client";

import Link from "next/link";
import { useState } from "react";
import { useAppWallet } from "@/components/providers";
import { Shell } from "@/components/shell";
import { sol } from "@/lib/money";
import { usePurpose } from "@/lib/purpose";
import { readWalletActivity } from "@/wallet/portfolio-client";

export function ActivityView() {
  const { session } = useAppWallet();
  return <ActivityPages key={`${session?.kind}:${session?.publicKey}`} />;
}

function ActivityPages() {
  const [cursor, setCursor] = useState<string>();
  const activity = usePurpose("portfolio", `activity:${cursor ?? ""}`, session => readWalletActivity(session, cursor));
  return (
    <Shell current="Positions" step="basket">
      <div className="max-w-xl">
        <h1 className="text-4xl font-medium tracking-tight">Activity</h1>
        {activity.message ? <p className="mt-3 text-sm text-muted">{activity.message}</p> : null}
        {activity.message === "This read needs your signature." ? <button type="button" className="mt-4 rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper" onClick={activity.signIn}>Sign the activity read</button> : null}
        {activity.message === "A key comes first." ? <Link href="/wallet?from=/activity" className="mt-4 inline-block text-sm text-rule">Open a wallet</Link> : null}
        {activity.state.phase === "loading" ? <p className="mt-4 text-sm text-muted">Reading activity.</p> : null}
        {activity.state.phase === "error" ? <p className="mt-4 text-sm text-held">{activity.state.message}</p> : null}
        {activity.state.phase === "ready" && activity.state.data.entries.length === 0 && activity.state.data.unresolvedAttempts.length === 0 ? (
          <p className="mt-6 font-mono text-3xl text-muted">No finalized signature</p>
        ) : null}
        {activity.state.phase === "ready" ? (
          <ul className="mt-6">
            {activity.state.data.unresolvedAttempts.map((attempt) => (
              <li key={attempt.id} className="border-t border-line py-4">
                <p className="text-held">{attempt.kind} · {attempt.state.replaceAll("_", " ")}</p>
                {attempt.basketId ? <Link href={`/progress?id=${attempt.basketId}`} className="text-rule">Open basket</Link> : null}
                {attempt.kind === "claim" && attempt.group ? <Link href={`/settle?group=${attempt.group}&market=${attempt.market}&leg=${attempt.legIndex}`} className="text-rule">Open claim</Link> : null}
                <p className="mt-1 break-all font-mono text-xs">{attempt.signature}</p>
              </li>
            ))}
            {activity.state.data.entries.map((entry) => {
              const fee = entry.evidence === "verified" ? sol(entry.walletFeeLamports) : null;
              return (
                <li key={entry.signature} className="border-t border-line py-4">
                  <p>{entry.claim ? "Claim" : entry.trade?.kind ?? "Transaction"} · {entry.outcome}</p>
                  <p className="break-all font-mono text-xs">{entry.signature}</p>
                  {fee ? <p className="mt-3 break-all font-mono text-3xl">{fee} SOL</p> : <p className="mt-3 font-mono text-3xl text-held">Withheld</p>}
                  <a href={entry.explorerUrl} className="mt-2 inline-block text-sm text-rule">Explorer</a>
                </li>
              );
            })}
          </ul>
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
