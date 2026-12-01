"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { markQuoteExpiry, useQuoteClock } from "@/lib/quote-clock";
import { DEFAULT_BUDGET_MICRO, DEFAULT_SLIPPAGE_BPS, MAX_BUDGET_MICRO, PRESET_BUDGETS_MICRO, type Scenario, type ScannerMarket } from "@paritypilot/domain";
import { BasketQuoteSummary } from "@/components/basket-quote-summary";
import { Shell } from "@/components/shell";
import { useAppWallet } from "@/components/providers";
import { backendUrl } from "@/lib/backend";
import { useLoad } from "@/lib/load";
import { musdc, signedMusdc, surplusTone } from "@/lib/money";
import { quoteHeld, readBudget, reasonLine } from "@/lib/rows";
import { readBasketSizing, readScannerMarket } from "@/scanner/client";

const budgetReasons = {
  empty: "Enter an amount.",
  format: "Use a number of mUSDC.",
  decimals: "Use at most 6 decimal places.",
  zero: "A size needs a positive amount.",
  minimum: "A size needs at least 0.000003 mUSDC.",
  cap: `Sizing stops at ${musdc(MAX_BUDGET_MICRO)} mUSDC.`,
};

export function SizeView({ group }: { group: string }) {
  const router = useRouter();
  const params = useSearchParams();
  const wallet = useAppWallet();
  const configured = backendUrl();
  const requested = budgetFromQuery(params.get("budget"));
  const [draft, setDraft] = useState("");
  const [reason, setReason] = useState<string | null>(null);
  const [quoteNonce, setQuoteNonce] = useState(0);
  const budget = "micro" in requested ? requested.micro : null;
  const market = useLoad(configured.ok && budget !== null ? `${group}:${budget}:${quoteNonce}` : null, (signal) => {
    if (!configured.ok) return Promise.reject(new Error(configured.reason));
    return readScannerMarket({ backend: configured.origin, group, budgetMicro: budget ?? undefined, signal });
  });
  const row = market.phase === "ready" ? market.data : null;
  const canSize = Boolean(row && row.approvalStatus === "approved" && row.integrityOk && row.lifecycle === "active");
  const sizing = useLoad(configured.ok && canSize && budget !== null ? `${group}:${budget}:${quoteNonce}` : null, (signal) => {
    if (!configured.ok || budget === null) return Promise.reject(new Error("The size is not available."));
    return readBasketSizing({ backend: configured.origin, group, budgetsMicro: [budget], slippageBps: DEFAULT_SLIPPAGE_BPS, strategy: "no", compare: true, signal }).then(markQuoteExpiry);
  });
  const quote = sizing.phase === "ready" ? sizing.data : null;
  const scenario = quote?.scenarios[0] ?? null;
  const clockExpired = useQuoteClock(quote?.validUntilUnix ?? null);
  const expired = Boolean(quote?.expired) || clockExpired;
  const positive = scenario?.status === "estimate" && surplusTone(scenario.protectedSurplusMicro ?? null) === "text-surplus" && !expired;
  const shellGroup = row ? { address: row.groupAddress, name: row.name, budget: budget ?? undefined } : null;

  const apply = (micro: bigint) => {
    setReason(null);
    setDraft("");
    router.replace(`/size/${group}?budget=${micro.toString()}`);
  };

  return (
    <Shell current="Market" step={positive ? "size" : "board"} group={shellGroup}>
      {!configured.ok ? <p className="max-w-xl text-sm text-muted">{configured.reason}</p> : null}
      {market.phase === "loading" ? <p className="text-sm text-muted">Reading the quote.</p> : null}
      {market.phase === "error" ? <p className="max-w-xl text-sm text-held">{market.message}</p> : null}
      {"error" in requested ? <p className="text-sm text-held">{requested.error}</p> : null}
      {row && !canSize && quoteHeld(row) ? <Held name={row.name} body={reasonLine(row)} /> : null}
      {row && !canSize && !quoteHeld(row) ? <Held name={row.name} body={reasonLine(row)} figure="—" /> : null}
      {row && canSize && budget !== null ? (
        <div className="max-w-3xl">
          <h1 className="text-4xl font-medium tracking-tight">{positive ? `Split it across ${row.outcomeLabels.join(", ")}` : `${row.name} stays off the rehearsal`}</h1>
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
              <span className="text-sm text-muted">Custom, up to {musdc(MAX_BUDGET_MICRO)}</span>
              <input value={draft} onChange={(event) => { setDraft(event.target.value); setReason(null); }} inputMode="decimal" placeholder="0.000000" className="mt-1 w-full rounded-xl border border-line bg-paper px-3 py-2 font-mono text-ink placeholder:text-muted" />
            </label>
            <button type="submit" className="rounded-xl border border-line px-3 py-2 text-sm">Use this size</button>
          </form>
          {reason ? <p className="mt-2 text-sm text-held">{reason}</p> : null}
          {sizing.phase === "loading" ? <p className="mt-8 text-sm text-muted">Reading this size. The previous figure is not being reused.</p> : null}
          {sizing.phase === "error" ? <p className="mt-8 text-sm text-held">{sizing.message}</p> : null}
          {expired ? (
            <div className="mt-8">
              <p className="font-mono text-4xl tracking-tight text-held sm:text-5xl">Quote expired</p>
              <p className="mt-3 max-w-xl text-sm text-muted">Spend and surplus are withheld. Nothing here is zero.</p>
              <button type="button" className="mt-6 rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper" onClick={() => setQuoteNonce((value) => value + 1)}>Refresh the quote</button>
            </div>
          ) : null}
          {scenario && quote && !expired ? <Sized row={row} scenario={scenario} budget={budget} positive={positive} hasWallet={wallet.session !== null} expiresAt={quote.validUntilUnix} comparison={quote.comparison?.scenarios[0]} /> : null}
        </div>
      ) : null}
    </Shell>
  );
}

function Sized({ row, scenario, budget, positive, hasWallet, expiresAt, comparison }: { row: ScannerMarket; scenario: Scenario; budget: bigint; positive: boolean; hasWallet: boolean; expiresAt: number; comparison?: Scenario }) {
  if (scenario.status !== "estimate" || !scenario.allocations) {
    return (
      <div className="mt-8">
        <p className="font-mono text-4xl tracking-tight text-held sm:text-5xl">Unavailable</p>
        <p className="mt-3 max-w-xl text-sm text-muted">{scenario.reason ?? "This size has no quote. Nothing here is zero."}</p>
        <BasketComparison no={scenario} yes={comparison} />
        <Link href="/scanner" className="mt-6 inline-block rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper">Back to the board</Link>
      </div>
    );
  }
  const next = positive
    ? hasWallet
      ? { href: `/review?group=${row.groupAddress}&budget=${budget.toString()}`, label: "Continue to the rehearsal" }
      : { href: `/wallet?from=${encodeURIComponent(`/size/${row.groupAddress}?budget=${budget.toString()}`)}`, label: "Choose a Devnet wallet" }
    : { href: "/scanner", label: "Back to the board" };
  return (
    <div key={`${budget}-${scenario.protectedSurplusMicro}`} className="figure-settle">
      {positive ? <Split labels={row.outcomeLabels} allocations={scenario.allocations} total={scenario.inputMicro ?? null} /> : null}
      <BasketQuoteSummary spend={scenario.inputMicro} payout={scenario.protectedPayoutMicro} protectedSurplus={scenario.protectedSurplusMicro}
        optimisticSurplus={scenario.optimisticSurplusMicro} expiresAt={expiresAt} />
      <BasketComparison no={scenario} yes={comparison} />
      <Link href={next.href} className="mt-6 inline-block rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper">{next.label}</Link>
      <details className="mt-10 text-sm text-muted">
        <summary className="cursor-pointer text-ink">Every figure on this quote</summary>
        <div className="mt-6 hidden grid-cols-5 gap-2 font-mono text-[11px] sm:grid"><span>Leg</span><span className="text-right">Spend</span><span className="text-right">Fee</span><span className="text-right">Expected NO</span><span className="text-right">Minimum NO</span></div>
        <ul>
          {scenario.allocations.map((leg, index) => (
            <li key={`${row.outcomeLabels[index]}-${index}`} className="border-t border-line py-3">
              <p>{row.outcomeLabels[index] ?? `Leg ${index + 1}`}</p>
              <dl className="mt-1 grid gap-1 font-mono text-sm sm:grid-cols-4">
                <div className="flex justify-between gap-4 sm:block"><dt className="text-muted">Spend</dt><dd className="sm:text-right">{musdc(leg.inputMicro) ?? "—"}</dd></div>
                <div className="flex justify-between gap-4 sm:block"><dt className="text-muted">Fee</dt><dd className="sm:text-right">{musdc(leg.feeMicro) ?? "—"}</dd></div>
                <div className="flex justify-between gap-4 sm:block"><dt className="text-muted">Expected NO</dt><dd className="sm:text-right">{musdc(leg.expectedOutputMicro) ?? "—"}</dd></div>
                <div className="flex justify-between gap-4 sm:block"><dt className="text-muted">Minimum NO</dt><dd className="sm:text-right">{musdc(leg.minimumOutputMicro) ?? "—"}</dd></div>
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
      <p className="mt-2 text-muted">Same budget, slippage and market snapshot. YES is available for analysis.</p>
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

function Split({ labels, allocations, total }: { labels: string[]; allocations: NonNullable<Scenario["allocations"]>; total: string | null }) {
  return (
    <figure className="mt-8">
      <div className="flex h-2 gap-1" aria-hidden>
        {allocations.map((leg, index) => <div key={index} className="min-w-0 rounded-full bg-ink" style={{ flexGrow: Number(leg.inputMicro), flexBasis: 0 }} />)}
      </div>
      <figcaption>
        <ol className="mt-3">
          {allocations.map((leg, index) => (
            <li key={index} className="flex items-baseline justify-between gap-4 border-t border-line py-3">
              <span className="min-w-0 truncate">{labels[index] ?? `Leg ${index + 1}`} <span className="text-muted">NO</span></span>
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
