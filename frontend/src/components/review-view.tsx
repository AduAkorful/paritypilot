"use client";

import Link from "next/link";
import { WalletDialogButton } from "@/components/wallet-dialog";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { markQuoteExpiry, useQuoteClock } from "@/lib/quote-clock";
import { useLiveWallet } from "@/lib/live-session";
import { calculateStrategyPayouts, DEFAULT_BUDGET_MICRO, DEFAULT_SLIPPAGE_BPS, MAX_BUDGET_MICRO, minimumFillExposure, type Scenario, type ScannerMarket } from "@paritypilot/domain";
import { BasketQuoteSummary } from "@/components/basket-quote-summary";
import { ExposureTable } from "@/components/basket-exposure";
import { Shell } from "@/components/shell";
import { backendUrl } from "@/lib/backend";
import { useActionScope } from "@/lib/action-scope";
import { listenForMarketChanges } from "@/lib/live-events";
import { useLoad, usePollingLoad, type SeededLoad } from "@/lib/load";
import { musdc } from "@/lib/money";
import { trackManualBasket } from "@/wallet/basket-client";
import { readMarketAvailability } from "@/wallet/market-availability";
import { readBasketSizingView, readScannerMarket } from "@/scanner/client";

const action = "mt-4 w-full rounded-2xl bg-ink px-4 py-3.5 text-sm font-medium text-paper";
const quiet = "mt-4 w-full rounded-2xl border border-line px-4 py-3.5 text-sm text-muted";

export function ReviewView({ initialMarket }: { initialMarket: ScannerMarket | null }) {
  const params = useSearchParams();
  const { wallet } = useLiveWallet();
  return <ReviewForm key={`${params}:${wallet.session?.kind}:${wallet.session?.publicKey}`} initialMarket={initialMarket} />;
}

function ReviewForm({ initialMarket }: { initialMarket: ScannerMarket | null }) {
  const beginAction = useActionScope();
  const params = useSearchParams();
  const group = params.get("group");
  const strategy = params.get("strategy") === "yes" ? "yes" : "no";
  const budgetRaw = params.get("budget");
  const budget = budgetRaw && /^\d+$/.test(budgetRaw) ? BigInt(budgetRaw) : DEFAULT_BUDGET_MICRO;
  const budgetOk = (budgetRaw === null || /^\d+$/.test(budgetRaw)) && budget >= 3n && budget <= MAX_BUDGET_MICRO;
  const configured = backendUrl();
  const { wallet, matches } = useLiveWallet();
  const router = useRouter();
  const terms = wallet.session ? `${wallet.session.kind}:${wallet.session.publicKey}:${group}:${budget}:${strategy}` : null;
  const [acceptedTerms, setAcceptedTerms] = useState<string | null>(() => {
    try { return typeof window !== "undefined" && terms && sessionStorage.getItem(`paritypilot.manual-risk.${terms}`) === "accepted" ? terms : null; }
    catch { return null; }
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [quoteNonce, setQuoteNonce] = useState(0);
  const [yesAcceptance, setYesAcceptance] = useState<string | null>(null);
  const accepted = terms !== null && acceptedTerms === terms;
  const marketKey = group ?? "";
  const marketSeed: SeededLoad<ScannerMarket> | undefined = initialMarket && group === initialMarket.groupAddress ? { key: marketKey, data: initialMarket } : undefined;
  const market = usePollingLoad(configured.ok && group ? marketKey : null, (signal) => {
    if (!configured.ok || !group) return Promise.reject(new Error("Choose a market from the board."));
    return readScannerMarket({ backend: configured.origin, group, budgetMicro: budgetOk ? budget : undefined, signal });
  }, 0, 12_000, marketSeed);
  const reviewed = market.data;
  const riskVersion = reviewed?.review.resolutionModel === "exactly_one_yes_all_no_on_cancellation" ? reviewed.decisionVersion : undefined;
  const yesTerms = terms && riskVersion !== undefined ? `${terms}:${riskVersion}` : null;
  const acceptsCancellation = strategy === "no" || (yesTerms !== null && yesTerms === yesAcceptance);
  const sizingKey = `${group}:${budget}:${strategy}`;
  const sizing = usePollingLoad(configured.ok && group && budgetOk && accepted && acceptsCancellation ? sizingKey : null, (signal) => {
    if (!configured.ok || !group) return Promise.reject(new Error("Choose a market from the board."));
    return readBasketSizingView({ backend: configured.origin, group, budgetMicro: budget, slippageBps: DEFAULT_SLIPPAGE_BPS, strategy, compare: true, signal })
      .then(view => ({ ...view, sizing: view.sizing ? markQuoteExpiry(view.sizing) : null }));
  }, quoteNonce, 4_000);
  useEffect(() => {
    if (!group) return;
    return listenForMarketChanges(() => setQuoteNonce(value => value + 1), group);
  }, [group]);
  const permission = useLoad(configured.ok && group ? group : null, async signal => {
    if (!configured.ok || !group) return false;
    if (process.env.NEXT_PUBLIC_HOSTED_DEVNET_EXECUTION === "1") {
      return (await readMarketAvailability(configured.origin, group, signal)).buy.enabled;
    }
    const response = await fetch(`${configured.origin}/capabilities`, { signal, cache: "no-store" });
    return response.ok && (await response.json()).manualTrade === true;
  });
  const canBuy = permission.phase === "ready" && permission.data;
  const row = sizing.data?.market ?? market.data;
  const quote = sizing.data?.sizing;
  const scenario = quote?.scenarios.find(item => item.budgetMicro === budget.toString() && item.strategy === strategy) ?? null;
  const scannerNoQualifies = strategy === "no" && row?.quoteFresh === true && row.quoteEligible && row.budgetMicro === budget.toString() &&
    /^\d+$/.test(row.protectedSurplusMicro ?? "") && BigInt(row.protectedSurplusMicro!) > 0n;
  const clockExpired = useQuoteClock(quote?.validUntilUnix ?? null);
  const expired = Boolean(quote?.expired) || clockExpired;
  const fundsReady = (wallet.balances?.solLamports ?? 0n) > 0n &&
    (wallet.balances?.musdcMicro ?? 0n) >= BigInt(scenario?.inputMicro ?? budget.toString());
  const hasPositiveEstimate = scenario?.status === "estimate" && /^[1-9][0-9]*$/.test(scenario.protectedSurplusMicro ?? "");
  const canRecord = canBuy && fundsReady && accepted && acceptsCancellation && (hasPositiveEstimate || scannerNoQualifies) && !busy;

  const record = async () => {
    if (!canRecord || !row || !configured.ok || !wallet.session) return;
    setBusy(true);
    setError(null);
    const signal = beginAction();
    const publicKey = wallet.session.publicKey;
    const kind = wallet.session.kind;
    try {
      const requestId = rememberRequest(publicKey, row.groupAddress, `${budget}:${strategy}:${riskVersion ?? ""}`);
      const created = await trackManualBasket({
        backend: configured.origin,
        wallet: publicKey,
        signal,
        isCurrent: matches(publicKey, kind), browser: kind !== "guest",
        sign: wallet.signBasketMessage,
      }, {
        requestId,
        groupAddress: row.groupAddress,
        budgetMicro: budget,
        acknowledgeManualRisk: true, strategy, yesRiskReviewVersion: strategy === "yes" ? riskVersion : undefined,
      });
      sessionStorage.removeItem(requestKey(publicKey, row.groupAddress, `${budget}:${strategy}:${riskVersion ?? ""}`));
      router.push(`/progress?id=${created.id}&group=${row.groupAddress}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The basket was not recorded.");
      setBusy(false);
    }
  };

  return (
    <Shell current="Review" step="rehearse" group={row ? { address: row.groupAddress, name: row.name, budget } : null}>
      <div className="panel mx-auto w-full max-w-3xl rounded-[28px] px-6 py-6 sm:px-8 sm:py-8">
        <p className="text-sm text-rule">{strategy.toUpperCase()} basket review · Devnet</p>
        <h1 className="mt-2 text-3xl font-medium tracking-tight">{row?.name ?? "Review your basket"}</h1>
        <p className="mt-2 text-sm leading-6 text-muted">Review how the basket will be executed. Your wallet asks for approval when you sign a transaction.</p>
        <div className="mt-6">
        <h2 className="text-sm font-medium">Execution options</h2>
        <div className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
          <div className="rounded-xl border border-line p-3"><p className="font-medium">One transaction approval</p><p className="mt-1 text-muted">Available on the basket screen when the market and wallet setup support it.</p></div>
          <div className="rounded-xl border border-rule/50 p-3"><p className="font-medium">Approve each leg separately</p><p className="mt-1 text-muted">Each leg is signed and reconciled before the next. An incomplete basket can leave exposure.</p></div>
        </div>
        </div>
        <p className="mt-4 text-sm text-held">{canBuy ? "Creating the basket opens the per-leg preparations." : "This market is available for quote review."}</p>
        {!group || !budgetOk ? (
          <>
            <h2 className="mt-4 text-xl font-medium">Choose a market first</h2>
            <Link href="/scanner" className={`${action} inline-block text-center`}>Open the scanner</Link>
          </>
        ) : !configured.ok ? <p className="mt-4 text-sm text-muted">{configured.reason}</p> : !wallet.session ? (
          <>
            <h2 className="mt-4 text-xl font-medium">Choose a Devnet wallet</h2>
            <p className="mt-3 text-sm leading-6 text-muted">Create a Guest wallet or connect a Solana wallet to review a basket. Your selected budget is {musdc(budget)} mUSDC.</p>
            <WalletDialogButton className={`${action} inline-block text-center`}>Connect wallet</WalletDialogButton>
          </>
        ) : (
          <>
            <h2 className="mt-6 text-xl font-medium">Your selected budget</h2>
            <p className="mt-2 text-sm text-muted">Maximum across all three legs · mUSDC</p>
            <p className="mt-1 break-all font-mono text-4xl tracking-tight sm:text-5xl">{musdc(budget)}</p>
            {market.error && !row ? <p role="status" className="mt-4 text-sm text-held">{market.error} Retrying automatically.</p> : null}
            {accepted && acceptsCancellation ? <BasketQuoteSummary spend={scenario?.inputMicro} payout={scenario?.protectedPayoutMicro} protectedSurplus={scenario?.protectedSurplusMicro}
              optimisticSurplus={scenario?.optimisticSurplusMicro} expiresAt={expired ? null : quote?.validUntilUnix ?? null}
              status={expired ? "Quote expired. A fresh transaction quote is prepared again before any funds move." : !quote ? sizing.error ?? (scenario?.reason ?? "Waiting for a quote.") : undefined} /> : null}
            {scannerNoQualifies && !scenario ? <p className="mt-3 rounded-xl border border-rule/40 p-3 text-sm text-muted">The current scanner quote is positive at this budget. Detailed sizing is catching up. A new transaction quote is checked before any funds move.</p> : null}
            {sizing.refreshing && !expired ? <p role="status" className="mt-2 text-xs text-muted">Refreshing the live quote…</p> : null}
            {scenario && row && !expired ? <Quote row={row} scenario={scenario} /> : null}
            {row ? <p className="mt-3 text-sm text-muted">Cancellation rules · {row.review.cancellationRules}</p> : null}
            {canBuy && wallet.session && !fundsReady ? <WalletDialogButton className="mt-3 inline-block text-sm text-rule">Check SOL and mUSDC funding</WalletDialogButton> : null}
            {strategy === "yes" ? <label className="mt-6 flex items-start gap-3 text-sm text-held">
              <input type="checkbox" className="mt-1" disabled={yesTerms === null} checked={acceptsCancellation} onChange={event => setYesAcceptance(event.target.checked ? yesTerms : null)} />
              <span>If this market is cancelled, your YES basket pays 0 mUSDC. I understand I can lose the full amount spent.{yesTerms === null ? " YES entry requires a current review that verifies these rules." : ""}</span>
            </label> : null}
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
            <button type="button" className={canRecord ? action : quiet} disabled={!canRecord} onClick={() => void record()}>
              {busy ? "Creating basket…" : "Create basket"}
            </button>
            {expired || sizing.error || !scenario ? <button type="button" className="mt-3 w-full text-sm text-rule" onClick={() => setQuoteNonce(value => value + 1)}>Refresh quote now</button> : null}
            <p className="mt-3 text-xs leading-5 text-muted">Creating the basket records your intent only. A fresh transaction quote is prepared for your review before each leg can move funds.</p>
            {error ? <p className="mt-3 text-sm text-held">{error}</p> : null}
          </>
        )}
      </div>
    </Shell>
  );
}

function Quote({ row, scenario }: { row: ScannerMarket; scenario: Scenario }) {
  if (scenario.status !== "estimate" || !scenario.allocations) return null;
  const partial = new Set(row.legAddresses).size === 3 && row.legAddresses.length === 3 && scenario.allocations.length === 3 &&
    scenario.allocations.every(leg => /^\d+$/.test(leg.inputMicro) && /^\d+$/.test(leg.minimumOutputMicro))
      ? minimumFillExposure(scenario.allocations.map((leg, index) => ({ ...leg, market: row.legAddresses[index]! })), scenario.strategy) : [];
  const normal = partial.length === 2 ? calculateStrategyPayouts(scenario.allocations.map((leg, index) => ({
    market: row.legAddresses[index]!, yesTokens: scenario.strategy === "yes" ? BigInt(leg.minimumOutputMicro) : null,
    noTokens: scenario.strategy === "no" ? BigInt(leg.minimumOutputMicro) : null,
  })), scenario.strategy) : null;
  return (
    <>
      <ol className="mt-6">
        {scenario.allocations.map((leg, index) => (
          <li key={index} className={`border-t border-line py-3 ${index === 0 ? "" : "text-muted"}`}>
            <div className="flex items-baseline justify-between gap-4">
              <span className="min-w-0 truncate"><span className="font-mono text-[11px]">{index + 1}</span> {row.outcomeLabels[index]}</span>
              <span className="shrink-0 font-mono">{musdc(leg.inputMicro) ?? "—"}</span>
            </div>
            <p className="mt-1 text-xs">{index === 0 ? "First planned leg" : "After the previous leg reconciles"}</p>
          </li>
        ))}
      </ol>
      {normal ? <dl className="mt-4 space-y-2 text-sm" aria-label="Normal settlement payouts">
        {normal.outcomes.map((outcome, index) => <div key={outcome.winningMarket} className="flex justify-between gap-4">
          <dt>If {row.outcomeLabels[index]} wins</dt><dd>{musdc(outcome.estimatedPayoutMicro)} mUSDC</dd>
        </div>)}
      </dl> : null}
      <section className="mt-5 rounded-xl border border-held/40 p-4 text-sm">
        <h2 className="font-medium">If fewer than three legs fill</h2>
        <p className="mt-2 text-muted">These examples use the minimum quoted fills and normal resolution. The result depends on which outcome wins.</p>
        {partial.map((exposure, index) => <ExposureTable key={index} title={index === 0 ? "After the first minimum fill" : "After two minimum fills"} labels={row.outcomeLabels} exposure={exposure} />)}
      </section>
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
