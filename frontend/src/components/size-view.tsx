"use client";

import Link from "next/link";
import { WalletDialogButton } from "@/components/wallet-dialog";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { markQuoteExpiry, useQuoteClock } from "@/lib/quote-clock";
import { calculateStrategyPayouts, DEFAULT_BUDGET_MICRO, DEFAULT_SLIPPAGE_BPS, MAX_BUDGET_MICRO, PRESET_BUDGETS_MICRO, type Scenario, type ScannerMarket } from "@paritypilot/domain";
import { BasketQuoteSummary } from "@/components/basket-quote-summary";
import { Shell } from "@/components/shell";
import { useAppWallet } from "@/components/providers";
import { backendUrl } from "@/lib/backend";
import { usePollingLoad } from "@/lib/load";
import { musdc, signedMusdc } from "@/lib/money";
import { quoteHeld, readBudget, reasonLine } from "@/lib/rows";
import { listenForMarketChanges } from "@/lib/live-events";
import { readBasketSizingView, type ScannerSizeView } from "@/scanner/client";

const budgetReasons = {
  empty: "Enter an amount.",
  format: "Use a number of mUSDC.",
  decimals: "Use at most 6 decimal places.",
  zero: "A size needs a positive amount.",
  minimum: "A size needs at least 0.000003 mUSDC.",
  cap: `Sizing stops at ${musdc(MAX_BUDGET_MICRO)} mUSDC.`,
};

export function SizeView({ group, initial }: { group: string; initial: { key: string; data: ScannerSizeView } | null }) {
  const router = useRouter();
  const params = useSearchParams();
  const strategy = params.get("strategy") === "yes" ? "yes" : "no";
  const wallet = useAppWallet();
  const configured = backendUrl();
  const requested = budgetFromQuery(params.get("budget"));
  const [draft, setDraft] = useState("");
  const [reason, setReason] = useState<string | null>(null);
  const [quoteNonce, setQuoteNonce] = useState(0);
  const budget = "micro" in requested ? requested.micro : null;
  const sizingKey = `${group}:${budget ?? "invalid"}:${strategy}`;
  const view = usePollingLoad(configured.ok && budget !== null ? sizingKey : null, signal => {
    if (!configured.ok || budget === null) return Promise.reject(new Error("The size is not available."));
    return readBasketSizingView({ backend: configured.origin, group, budgetMicro: budget, slippageBps: DEFAULT_SLIPPAGE_BPS, strategy, compare: true, signal });
  }, quoteNonce, 4_000, initial?.key === sizingKey ? initial : undefined);
  useEffect(() => group ? listenForMarketChanges(() => setQuoteNonce(value => value + 1), group) : undefined, [group]);
  const row = view.data?.market ?? null;
  const canSize = Boolean(row && row.approvalStatus === "approved" && row.integrityOk && row.lifecycle === "active");
  const quote = view.data?.sizing ? markQuoteExpiry(view.data.sizing) : null;
  const sizing = { data: quote, loading: view.loading, refreshing: view.refreshing, error: view.error ?? view.data?.sizingError ?? null };
  const scenario = quote?.scenarios.find(item => item.budgetMicro === budget?.toString() && item.strategy === strategy) ?? null;
  const benchmarkScenarios = quote?.scenarios.filter(item => PRESET_BUDGETS_MICRO.some(preset => preset.toString() === item.budgetMicro)) ?? [];
  const clockExpired = useQuoteClock(quote?.validUntilUnix ?? null);
  const expired = Boolean(quote?.expired) || clockExpired;
  const positive = scenario?.status === "estimate" && /^\d+$/.test(scenario.protectedSurplusMicro ?? "") && BigInt(scenario.protectedSurplusMicro!) > 0n;
  const shellGroup = row ? { address: row.groupAddress, name: row.name, budget: budget ?? undefined } : null;

  const apply = (micro: bigint) => {
    setReason(null);
    setDraft("");
    router.replace(`/size/${group}?budget=${micro.toString()}&strategy=${strategy}`);
  };

  return (
    <Shell current="Market" step={positive ? "size" : "board"} group={shellGroup}>
      {!configured.ok ? <p className="max-w-xl text-sm text-muted">{configured.reason}</p> : null}
      {view.loading && !row ? <p className="text-sm text-muted">Reading the market and sizing the basket.</p> : null}
      {(view.error || view.data?.sizingError) && !row ? <p role="status" className="max-w-xl text-sm text-held">{view.error ?? view.data?.sizingError} Retrying automatically.</p> : null}
      {"error" in requested ? <p className="text-sm text-held">{requested.error}</p> : null}
      {row && !canSize && quoteHeld(row) ? <Held name={row.name} body={reasonLine(row)} /> : null}
      {row && !canSize && !quoteHeld(row) ? <Held name={row.name} body={reasonLine(row)} figure="—" /> : null}
      {row && canSize && budget !== null ? (
        <div className="max-w-3xl">
          <Link href={`/market/${group}?budget=${budget}`} className="text-sm text-rule">← Market details</Link>
          <nav aria-label="Basket side" className="mt-5 flex gap-4 text-sm text-rule">
            {(["yes", "no"] as const).map(side => <Link key={side} aria-current={side === strategy ? "page" : undefined} href={`/size/${group}?budget=${budget}&strategy=${side}`}>Size {side.toUpperCase()} basket</Link>)}
          </nav>
          <h1 className="mt-2 text-3xl font-medium tracking-tight sm:text-4xl">{row.name}</h1>
          <p className="mt-3 text-sm leading-6 text-muted">Choose a total budget across {row.outcomeLabels.join(", ")}. Your quote includes protocol fees.</p>
          <div role="group" aria-label="Budget presets" className="mt-6 flex flex-wrap gap-2">
            {PRESET_BUDGETS_MICRO.map((preset) => (
              <button key={preset.toString()} type="button" aria-pressed={budget === preset} onClick={() => apply(preset)} className={`rounded-full border px-3 py-1.5 font-mono text-sm ${budget === preset ? "border-rule text-ink" : "border-line text-muted"}`}>
                {musdc(preset)}
              </button>
            ))}
          </div>
          <form className="mt-4 flex flex-wrap items-end gap-2" onSubmit={(event) => {
            event.preventDefault();
            const parsed = readBudget(draft);
            if (!parsed.ok) { setReason(budgetReasons[parsed.reason]); return; }
            apply(parsed.micro);
          }}>
            <label className="min-w-0 flex-1">
              <span className="text-sm text-muted">Custom · current app Devnet cap {musdc(MAX_BUDGET_MICRO)} mUSDC</span>
              <input value={draft} onChange={(event) => { setDraft(event.target.value); setReason(null); }} inputMode="decimal" placeholder="0.000000" className="mt-1 w-full rounded-xl border border-line bg-paper px-3 py-2 font-mono text-ink placeholder:text-muted" />
            </label>
            <button type="submit" className="rounded-xl border border-line px-3 py-2 text-sm">Use this size</button>
          </form>
          <p className="mt-2 text-xs text-muted">This is a provisional app limit, not the market’s liquidity limit. Quotes still determine whether this budget can be filled safely.</p>
          {reason ? <p className="mt-2 text-sm text-held">{reason}</p> : null}
          <Link href={`/inbox?tab=settings&budget=${budget}`} className="mt-4 inline-block text-sm text-rule">Alert me at this budget →</Link>
          <section className="mt-6 rounded-2xl border border-line bg-slip p-5">
            <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="font-medium">{strategy.toUpperCase()} basket quote</h2><button type="button" className="text-sm text-rule" onClick={() => setQuoteNonce(value => value + 1)}>Refresh the quote</button></div>
            <BasketQuoteSummary spend={scenario?.inputMicro} payout={scenario?.protectedPayoutMicro} protectedSurplus={scenario?.protectedSurplusMicro}
              optimisticSurplus={scenario?.optimisticSurplusMicro} expiresAt={expired ? null : quote?.validUntilUnix ?? null}
              status={expired ? "Quote expired. Checking for a fresh quote…" : !quote ? sizing.error ?? (scenario?.reason ?? "Waiting for a quote.") : undefined} />
            {sizing.refreshing && !expired ? <p role="status" className="mt-2 text-xs text-muted">Refreshing the live quote…</p> : null}
            {strategy === "yes" ? <p className="mt-4 text-sm text-held">{row.review.resolutionModel === "exactly_one_yes_all_no_on_cancellation" ? "If this market is cancelled, your YES basket pays 0 mUSDC." : "YES cancellation treatment is unverified for this market."}</p> : null}
          </section>
          {scenario && quote ? <Sized row={row} scenario={scenario} budget={budget} positive={positive} quoteExpired={expired} hasWallet={wallet.session !== null} comparison={quote.comparison?.scenarios.find(item => item.budgetMicro === budget.toString() && item.strategy !== strategy)} benchmarks={benchmarkScenarios} largest={quote.largestPositiveTestedBudgetMicro ?? null} /> : sizing.loading || sizing.refreshing ? <p role="status" className="mt-5 text-sm text-muted">Loading a fresh quote…</p> : sizing.error ? <p role="status" className="mt-5 text-sm text-muted">{sizing.error} Retrying automatically.</p> : null}
          {!scenario && strategy === "no" && row.quoteFresh && row.quoteEligible && row.budgetMicro === budget.toString() && /^\d+$/.test(row.protectedSurplusMicro ?? "") && BigInt(row.protectedSurplusMicro!) > 0n ? <div className="mt-5 rounded-xl border border-rule/40 p-4 text-sm"><p className="text-muted">The live scanner quote qualifies at this budget. Detailed sizing is catching up; Review will refresh the quote before any transaction is prepared.</p><WalletDialogButton next={`/review?group=${row.groupAddress}&budget=${budget.toString()}&strategy=no`} continueWhenConnected className="mt-4 inline-block rounded-2xl bg-ink px-4 py-3 font-medium text-paper">{wallet.session ? "Continue to review" : "Connect wallet to continue"}</WalletDialogButton></div> : null}
        </div>
      ) : null}
    </Shell>
  );
}

function Sized({ row, scenario, budget, positive, quoteExpired, hasWallet, comparison, benchmarks, largest }: { row: ScannerMarket; scenario: Scenario; budget: bigint; positive: boolean; quoteExpired: boolean; hasWallet: boolean; comparison?: Scenario; benchmarks: Scenario[]; largest: string | null }) {
  if (quoteExpired) {
    const href = `/review?group=${row.groupAddress}&budget=${budget.toString()}&strategy=${scenario.strategy}`;
    return <div className="mt-6 rounded-xl border border-line p-4 text-sm"><p className="text-muted">The last quote expired. {positive ? "You can continue to Review; the basket is re-quoted before any transaction is prepared." : "Checking the latest market data. No current positive quote is available yet."}</p>{positive ? <WalletDialogButton next={href} continueWhenConnected className="mt-4 inline-block rounded-2xl bg-ink px-4 py-3 font-medium text-paper">{hasWallet ? "Continue to review" : "Connect wallet to continue"}</WalletDialogButton> : <Link href={`/scanner?budget=${budget}`} className="mt-4 inline-block text-rule">Back to markets</Link>}</div>;
  }
  if (scenario.status !== "estimate" || !scenario.allocations) {
    return (
      <div className="mt-8">
        <BasketComparison no={scenario} yes={comparison} />
        <Link href={`/scanner?budget=${budget}`} className="mt-6 inline-block rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper">Back to markets</Link>
      </div>
    );
  }
  const allocations = scenario.allocations;
  const normal = row.legAddresses.length === 3 && new Set(row.legAddresses).size === 3 && allocations.length === 3 &&
    allocations.every(leg => /^\d+$/.test(leg.minimumOutputMicro))
    ? calculateStrategyPayouts(allocations.map((leg, index) => ({
      market: row.legAddresses[index]!,
      yesTokens: scenario.strategy === "yes" ? BigInt(leg.minimumOutputMicro) : null,
      noTokens: scenario.strategy === "no" ? BigInt(leg.minimumOutputMicro) : null,
    })), scenario.strategy)
    : null;
  const next = positive
    ? { href: `/review?group=${row.groupAddress}&budget=${budget.toString()}&strategy=${scenario.strategy}`, label: "Continue to review" }
    : { href: `/scanner?budget=${budget}`, label: "Back to markets" };
  return (
    <div>
      {positive ? <Split strategy={scenario.strategy} labels={row.outcomeLabels} allocations={scenario.allocations} total={scenario.inputMicro ?? null} /> : null}
      <BasketComparison no={scenario} yes={comparison} />
      {normal ? <dl className="mt-4 space-y-2 text-sm" aria-label="Normal settlement payouts">
        {normal.outcomes.map((outcome, index) => <div key={outcome.winningMarket} className="flex justify-between gap-4">
          <dt>If {row.outcomeLabels[index]} wins</dt><dd>{musdc(outcome.estimatedPayoutMicro)} mUSDC</dd>
        </div>)}
      </dl> : null}
      <section className="mt-6 rounded-2xl border border-line bg-slip p-4 text-sm"><h2 className="font-medium">Largest positive size tested</h2><p className="mt-2 font-mono text-lg">{largest ? `${musdc(largest)} mUSDC` : benchmarks.some(item => item.status === "estimate") ? "None at tested sizes" : "Unavailable"}</p><ul className="mt-3 space-y-1 text-muted">{benchmarks.map(item => <li key={item.budgetMicro}>{musdc(item.budgetMicro)} mUSDC · {item.status === "estimate" ? `${signedMusdc(item.protectedSurplusMicro)} mUSDC protected surplus` : "Unavailable"}</li>)}</ul></section>
      {positive ? <WalletDialogButton next={next.href} continueWhenConnected className="mt-6 inline-block rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper">{hasWallet ? next.label : "Connect wallet to continue"}</WalletDialogButton> :
        <Link href={next.href} className="mt-6 inline-block rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper">{next.label}</Link>}
      <details className="mt-10 text-sm text-muted">
        <summary className="cursor-pointer text-ink">Every figure on this quote</summary>
        <div className="mt-6 hidden grid-cols-5 gap-2 font-mono text-[11px] sm:grid"><span>Leg</span><span className="text-right">Spend</span><span className="text-right">Fee</span><span className="text-right">Expected {scenario.strategy.toUpperCase()}</span><span className="text-right">Minimum {scenario.strategy.toUpperCase()}</span></div>
        <ul>
          {scenario.allocations.map((leg, index) => (
            <li key={`${row.outcomeLabels[index]}-${index}`} className="border-t border-line py-3">
              <p>{row.outcomeLabels[index] ?? `Leg ${index + 1}`}</p>
              <dl className="mt-1 grid gap-1 font-mono text-sm sm:grid-cols-4">
                <div className="flex justify-between gap-4 sm:block"><dt className="text-muted">Spend</dt><dd className="sm:text-right">{musdc(leg.inputMicro) ?? "—"}</dd></div>
                <div className="flex justify-between gap-4 sm:block"><dt className="text-muted">Fee</dt><dd className="sm:text-right">{musdc(leg.feeMicro) ?? "—"}</dd></div>
                <div className="flex justify-between gap-4 sm:block"><dt className="text-muted">Expected {scenario.strategy.toUpperCase()}</dt><dd className="sm:text-right">{musdc(leg.expectedOutputMicro) ?? "—"}</dd></div>
                <div className="flex justify-between gap-4 sm:block"><dt className="text-muted">Minimum {scenario.strategy.toUpperCase()}</dt><dd className="sm:text-right">{musdc(leg.minimumOutputMicro) ?? "—"}</dd></div>
              </dl>
            </li>
          ))}
        </ul>
        <p className="mt-3">Slippage bound {DEFAULT_SLIPPAGE_BPS} bps. Cancellation payout {musdc(scenario.cancellationPayoutMicro ?? null) ?? "unavailable"}.</p>
      </details>
    </div>
  );
}

function BasketComparison({ no, yes }: { no: Scenario; yes?: Scenario }) {
  if (!yes) return null;
  return (
    <details className="mt-6 text-sm">
      <summary className="cursor-pointer">Compare NO and YES estimates</summary>
      <p className="mt-2 text-muted">Both estimates use the same budget, slippage and market snapshot.</p>
      <dl className="mt-2 grid grid-cols-2 gap-3">
        {[no, yes].map(side => <div key={side.strategy}>
          <dt>{side.strategy.toUpperCase()}</dt>
          <dd>{side.status === "estimate"
            ? `Protected surplus ${signedMusdc(side.protectedSurplusMicro)} mUSDC`
            : side.reason ?? "Estimate unavailable"}</dd>
        </div>)}
      </dl>
    </details>
  );
}

function Split({ strategy, labels, allocations, total }: { strategy: Scenario["strategy"]; labels: string[]; allocations: NonNullable<Scenario["allocations"]>; total: string | null }) {
  return (
    <figure className="mt-8">
      <div className="flex h-2 gap-1" aria-hidden>
        {allocations.map((leg, index) => <div key={index} className="min-w-0 rounded-full bg-ink" style={{ flexGrow: Number(leg.inputMicro), flexBasis: 0 }} />)}
      </div>
      <figcaption>
        <ol className="mt-3">
          {allocations.map((leg, index) => (
            <li key={index} className="flex items-baseline justify-between gap-4 border-t border-line py-3">
              <span className="min-w-0 truncate">{labels[index] ?? `Leg ${index + 1}`} <span className="text-muted">{strategy.toUpperCase()}</span></span>
              <span className="shrink-0 font-mono text-lg">{musdc(leg.inputMicro) ?? "—"}</span>
            </li>
          ))}
        </ol>
        <p className="flex items-baseline justify-between gap-4 border-t border-line py-3">
          <span className="text-sm text-muted">mUSDC</span>
          <span className="font-mono text-2xl">{musdc(total) ?? "—"}</span>
        </p>
      </figcaption>
    </figure>
  );
}

function Held({ name, body, figure = "Held" }: { name: string; body: string; figure?: string }) {
  return (
    <div className="max-w-3xl">
      <h1 className="text-4xl font-medium tracking-tight">{name}</h1>
      <p className={`mt-6 font-mono text-4xl tracking-tight sm:text-5xl ${figure === "Held" ? "text-held" : ""}`}>{figure}</p>
      <p className="mt-2 max-w-xl text-sm text-muted">{body}</p>
      <Link href="/scanner" className="mt-8 inline-block rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper">Back to the board</Link>
    </div>
  );
}

function budgetFromQuery(raw: string | null): { micro: bigint } | { error: string } {
  if (raw === null || raw === "") return { micro: DEFAULT_BUDGET_MICRO };
  if (!/^\d+$/.test(raw)) return { error: "Use a number of mUSDC." };
  const micro = BigInt(raw);
  if (micro < 3n) return { error: "A size needs at least 0.000003 mUSDC." };
  if (micro > MAX_BUDGET_MICRO) return { error: `Sizing stops at ${musdc(MAX_BUDGET_MICRO)} mUSDC.` };
  return { micro };
}
