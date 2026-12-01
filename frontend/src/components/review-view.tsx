"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { markQuoteExpiry, useQuoteClock } from "@/lib/quote-clock";
import { useLiveWallet } from "@/lib/live-session";
import { DEFAULT_BUDGET_MICRO, DEFAULT_SLIPPAGE_BPS, MAX_BUDGET_MICRO, minimumFillExposure, type Scenario, type ScannerMarket } from "@paritypilot/domain";
import { BasketQuoteSummary } from "@/components/basket-quote-summary";
import { ExposureTable } from "@/components/basket-exposure";
import { Shell } from "@/components/shell";
import { backendUrl } from "@/lib/backend";
import { useActionScope } from "@/lib/action-scope";
import { useLoad } from "@/lib/load";
import { musdc } from "@/lib/money";
import { trackManualBasket } from "@/wallet/basket-client";
import { readMarketAvailability } from "@/wallet/market-availability";
import { readBasketSizing, readScannerMarket } from "@/scanner/client";

const action = "mt-4 w-full rounded-2xl bg-ink px-4 py-3.5 text-sm font-medium text-paper";
const quiet = "mt-4 w-full rounded-2xl border border-line px-4 py-3.5 text-sm text-muted";

export function ReviewView() {
  const params = useSearchParams();
  const { wallet } = useLiveWallet();
  return <ReviewForm key={`${params}:${wallet.session?.kind}:${wallet.session?.publicKey}`} />;
}

function ReviewForm() {
  const beginAction = useActionScope();
  const params = useSearchParams();
  const group = params.get("group");
  const budgetRaw = params.get("budget");
  const budget = budgetRaw && /^\d+$/.test(budgetRaw) ? BigInt(budgetRaw) : DEFAULT_BUDGET_MICRO;
  const budgetOk = budget >= 3n && budget <= MAX_BUDGET_MICRO;
  const configured = backendUrl();
  const { wallet, matches } = useLiveWallet();
  const router = useRouter();
  const terms = wallet.session ? `${wallet.session.kind}:${wallet.session.publicKey}:${group}:${budget}` : null;
  const [acceptedTerms, setAcceptedTerms] = useState<string | null>(() => {
    try { return typeof window !== "undefined" && terms && sessionStorage.getItem(`paritypilot.manual-risk.${terms}`) === "accepted" ? terms : null; }
    catch { return null; }
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [quoteNonce, setQuoteNonce] = useState(0);
  const accepted = terms !== null && acceptedTerms === terms;
  const market = useLoad(configured.ok && group ? group : null, (signal) => {
    if (!configured.ok || !group) return Promise.reject(new Error("Choose a market from the board."));
    return readScannerMarket({ backend: configured.origin, group, budgetMicro: budgetOk ? budget : undefined, signal });
  });
  const sizing = useLoad(configured.ok && group && budgetOk && accepted ? `${group}:${budget}:${quoteNonce}` : null, (signal) => {
    if (!configured.ok || !group) return Promise.reject(new Error("Choose a market from the board."));
    return readBasketSizing({ backend: configured.origin, group, budgetsMicro: [budget], slippageBps: DEFAULT_SLIPPAGE_BPS, strategy: "no", signal }).then(markQuoteExpiry);
  });
  const permission = useLoad(configured.ok && group ? group : null, async signal => {
    if (!configured.ok || !group) return false;
    if (process.env.NEXT_PUBLIC_HOSTED_DEVNET_EXECUTION === "1") {
      return (await readMarketAvailability(configured.origin, group, signal)).buy.enabled;
    }
    const response = await fetch(`${configured.origin}/capabilities`, { signal, cache: "no-store" });
    return response.ok && (await response.json()).manualTrade === true;
  });
  const canBuy = permission.phase === "ready" && permission.data;
  const row = market.phase === "ready" ? market.data : null;
  const quote = sizing.phase === "ready" ? sizing.data : null;
  const scenario = quote?.scenarios[0] ?? null;
  const clockExpired = useQuoteClock(quote?.validUntilUnix ?? null);
  const expired = Boolean(quote?.expired) || clockExpired;
  const fundsReady = (wallet.balances?.solLamports ?? 0n) > 0n &&
    (wallet.balances?.musdcMicro ?? 0n) >= BigInt(scenario?.inputMicro ?? budget.toString());
  const canRecord = canBuy && fundsReady && accepted && scenario?.status === "estimate" && /^[1-9][0-9]*$/.test(scenario.protectedSurplusMicro ?? "") && !expired && !busy;

  const record = async () => {
    if (!canRecord || !row || !configured.ok || !wallet.session || !quote || Date.now() >= quote.validUntilUnix * 1000) return;
    setBusy(true);
    setError(null);
    const signal = beginAction();
    const publicKey = wallet.session.publicKey;
    const kind = wallet.session.kind;
    try {
      const requestId = rememberRequest(publicKey, row.groupAddress, budget.toString());
      const created = await trackManualBasket({
        backend: configured.origin,
        wallet: publicKey,
        signal,
        isCurrent: matches(publicKey, kind),
        sign: wallet.signBasketMessage,
      }, {
        requestId,
        groupAddress: row.groupAddress,
        budgetMicro: budget,
        acknowledgeManualRisk: true,
      });
      sessionStorage.removeItem(requestKey(publicKey, row.groupAddress, budget.toString()));
      router.push(`/progress?id=${created.id}&group=${row.groupAddress}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The basket was not recorded.");
      setBusy(false);
    }
  };

  return (
    <Shell current="Review" step="rehearse" group={row ? { address: row.groupAddress, name: row.name, budget } : null}>
      <div className="panel mx-auto w-full max-w-md rounded-[28px] px-6 py-6">
        <p className="text-sm text-held">{canBuy ? "Recording a basket opens the per-leg approvals." : "This market is available for quote review."}</p>
        {!group || !budgetOk ? (
          <>
            <h1 className="mt-4 text-3xl font-medium tracking-tight">Choose a market first</h1>
            <Link href="/scanner" className={`${action} inline-block text-center`}>Open the scanner</Link>
          </>
        ) : !configured.ok ? <p className="mt-4 text-sm text-muted">{configured.reason}</p> : !wallet.session ? (
          <>
            <h1 className="mt-4 text-3xl font-medium tracking-tight">Choose a Devnet wallet</h1>
            <p className="mt-3 text-sm leading-6 text-muted">Create a Guest wallet or connect Phantom to review a sequential basket. Your selected budget is {musdc(budget)} mUSDC.</p>
            <Link href={`/wallet?from=${encodeURIComponent(`/review?group=${group}&budget=${budget.toString()}`)}`} className={`${action} inline-block text-center`}>Open wallet options</Link>
          </>
        ) : (
          <>
            <h1 className="mt-4 text-3xl font-medium tracking-tight">Approve {row?.outcomeLabels[0] ?? "the first leg"} only</h1>
            <p className="mt-6 text-sm text-muted">You spend at most</p>
            {expired ? <p className="mt-1 font-mono text-4xl text-held">Quote expired</p> : <p className="mt-1 break-all font-mono text-4xl tracking-tight sm:text-5xl">{musdc(budget)}</p>}
            {market.phase === "error" || sizing.phase === "error" ? <p className="mt-4 text-sm text-held">{market.phase === "error" ? market.message : sizing.phase === "error" ? sizing.message : ""}</p> : null}
            {scenario && quote && row && !expired ? <Quote row={row} scenario={scenario} expiresAt={quote.validUntilUnix} /> : null}
            {canBuy && wallet.session && !fundsReady ? <Link className="mt-3 inline-block text-sm text-rule"
              href={`/wallet?from=${encodeURIComponent(`/review?group=${group}&budget=${budget}`)}`}>Check SOL and mUSDC funding</Link> : null}
            <label className="mt-6 flex items-start gap-3 text-sm text-muted">
              <input type="checkbox" checked={accepted} onChange={(event) => {
                const checked = event.target.checked;
                setAcceptedTerms(checked ? terms : null);
                if (!terms) return;
                try {
                  const key = `paritypilot.manual-risk.${terms}`;
                  if (checked) sessionStorage.setItem(key, "accepted");
                  else sessionStorage.removeItem(key);
                } catch { /* The current session can still acknowledge. */ }
              }} className="mt-1" />
              <span>I understand these trades execute separately. An incomplete basket can leave me exposed to losses.</span>
            </label>
            {expired ? <button type="button" className={action} onClick={() => setQuoteNonce((value) => value + 1)}>Refresh quote</button> : (
              <button type="button" className={canRecord ? action : quiet} disabled={!canRecord} onClick={() => void record()}>
                {busy ? "Recording the basket" : "Record basket"}
              </button>
            )}
            {accepted ? <p className="mt-3 text-xs text-muted">Each leg needs its own approval after the previous one reconciles.</p> : null}
            {error ? <p className="mt-3 text-sm text-held">{error}</p> : null}
          </>
        )}
      </div>
    </Shell>
  );
}

function Quote({ row, scenario, expiresAt }: { row: ScannerMarket; scenario: Scenario; expiresAt: number }) {
  if (scenario.status !== "estimate" || !scenario.allocations) {
    return <p className="mt-4 text-sm text-muted">{scenario.reason ?? "This quote is unavailable. Nothing here is zero."}</p>;
  }
  const partial = new Set(row.legAddresses).size === 3 && row.legAddresses.length === 3 && scenario.allocations.length === 3 &&
    scenario.allocations.every(leg => /^\d+$/.test(leg.inputMicro) && /^\d+$/.test(leg.minimumOutputMicro))
      ? minimumFillExposure(scenario.allocations.map((leg, index) => ({ ...leg, market: row.legAddresses[index]! }))) : [];
  return (
    <>
      <ol className="mt-6">
        {scenario.allocations.map((leg, index) => (
          <li key={index} className={`border-t border-line py-3 ${index === 0 ? "" : "text-muted"}`}>
            <div className="flex items-baseline justify-between gap-4">
              <span className="min-w-0 truncate"><span className="font-mono text-[11px]">{index + 1}</span> {row.outcomeLabels[index]}</span>
              <span className="shrink-0 font-mono">{musdc(leg.inputMicro) ?? "—"}</span>
            </div>
            <p className="mt-1 text-xs">{index === 0 ? "This signature" : "After the previous leg reconciles"}</p>
          </li>
        ))}
      </ol>
      <BasketQuoteSummary spend={scenario.inputMicro} payout={scenario.protectedPayoutMicro} protectedSurplus={scenario.protectedSurplusMicro}
        optimisticSurplus={scenario.optimisticSurplusMicro} expiresAt={expiresAt} />
      <details className="mt-4 text-sm">
        <summary className="cursor-pointer">If you stop before all three legs fill</summary>
        {partial.map((exposure, index) => <ExposureTable key={index} title={index === 0 ? "After the first minimum fill" : "After two minimum fills"} labels={row.outcomeLabels} exposure={exposure} />)}
      </details>
      <p className="mt-3 text-sm text-muted">Cancellation rules · {row.review.cancellationRules}</p>
    </>
  );
}

function requestKey(wallet: string, group: string, budget: string): string {
  return `paritypilot.basket-request.${wallet}.${group}.${budget}`;
}

function rememberRequest(wallet: string, group: string, budget: string): string {
  const key = requestKey(wallet, group, budget);
  const existing = sessionStorage.getItem(key);
  if (existing && /^[0-9a-f-]{36}$/i.test(existing)) return existing;
  const created = crypto.randomUUID();
  sessionStorage.setItem(key, created);
  return created;
}
