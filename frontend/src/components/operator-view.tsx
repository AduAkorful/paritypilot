"use client";

import { useState } from "react";
import { groupFingerprint, type ActivityCategory, type AnalyticsReport, type CatalogReviewRecord, type MarketReview, type OperatorReadinessReport } from "@paritypilot/domain";
import { Shell } from "@/components/shell";
import { useActionScope } from "@/lib/action-scope";
import { useLiveWallet } from "@/lib/live-session";
import { musdc, signedMusdc, sol } from "@/lib/money";
import { backendUrl } from "@/lib/backend";
import { readOperatorAnalytics, readOperatorReadiness, readReviewQueue, reviewMarket } from "@/operator/client";

const card = "panel rounded-2xl p-5";
const labels: Record<ActivityCategory, string> = {
  operator_test: "Operator test",
  guided_demo: "Guided demo",
  independent: "Independent",
  unclassified: "Unclassified",
};

export function OperatorView() {
  const { wallet } = useLiveWallet();
  return <OperatorSession key={`${wallet.session?.kind}:${wallet.session?.publicKey}`} />;
}

function OperatorSession() {
  const { wallet, matches } = useLiveWallet();
  const beginAction = useActionScope();
  const [busy, setBusy] = useState(false);
  const configured = backendUrl();
  const [readiness, setReadiness] = useState<OperatorReadinessReport | null>(null);
  const [queue, setQueue] = useState<CatalogReviewRecord[] | null>(null);
  const [analytics, setAnalytics] = useState<AnalyticsReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState("");
  const [rulesNote, setRulesNote] = useState("");
  const [riskNote, setRiskNote] = useState("");
  const [normalResolution, setNormalResolution] = useState("");
  const [settlementEvidence, setSettlementEvidence] = useState("");
  const [cancellationRules, setCancellationRules] = useState("");
  const [rulesSource, setRulesSource] = useState("");
  const [definitions, setDefinitions] = useState(["", "", ""]);
  const record = queue?.find((item) => item.groupAddress === selected) ?? queue?.[0] ?? null;

  const session = () => {
    if (!configured.ok || !wallet.session) throw new Error(configured.ok ? "Connect the operator wallet." : configured.reason);
    const signal = beginAction();
    const publicKey = wallet.session.publicKey;
    const kind = wallet.session.kind;
    return {
      backend: configured.origin,
      operator: publicKey,
      signal,
      isCurrent: matches(publicKey, kind),
      sign: wallet.signOperatorMessage,
    };
  };

  const open = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const review = await readReviewQueue(session());
      setQueue(review.groups);
      setSelected(current => current || review.groups[0]?.groupAddress || "");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The review queue could not be loaded.");
    } finally {
      setBusy(false);
    }
  };

  const readReport = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const current = session();
      const ready = await readOperatorReadiness(current);
      setReadiness(ready);
      setAnalytics(await readOperatorAnalytics(current));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Operator reports could not be loaded.");
    } finally {
      setBusy(false);
    }
  };

  const decide = async (status: "approved" | "suspended") => {
    if (busy) return;
    if (!record || !rulesNote.trim() || !riskNote.trim()) {
      setError("Rules and risk notes are required.");
      return;
    }
    setBusy(true);
    const basis = { decisionVersion: record.decisionVersion, observedFingerprint: record.observation ? groupFingerprint(record.observation) : null };
    try {
      if (status === "suspended") {
        await reviewMarket(session(), record.groupAddress, { ...basis, status, rulesNote, riskNote });
      } else {
        if (definitions.some((item) => !item.trim()) || !normalResolution.trim() || !settlementEvidence.trim() || !cancellationRules.trim() || !rulesSource.trim()) {
          setError("Approval needs the resolution evidence for all three outcomes.");
          return;
        }
        const reviewEvidence: MarketReview = {
          authority: record.authority,
          deadlineUnix: record.endUnix,
          outcomes: [
            { legAddress: record.legAddresses[0] ?? "", definition: definitions[0] ?? "" },
            { legAddress: record.legAddresses[1] ?? "", definition: definitions[1] ?? "" },
            { legAddress: record.legAddresses[2] ?? "", definition: definitions[2] ?? "" },
          ],
          normalResolution,
          settlementEvidence,
          cancellationRules,
          rulesSource,
        };
        await reviewMarket(session(), record.groupAddress, { ...basis, status, rulesNote, riskNote, reviewEvidence });
      }
      setQueue((await readReviewQueue(session())).groups);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The decision was not recorded.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Shell current="Help" step="start">
      <h1 className="text-4xl font-medium tracking-tight">{record ? record.name : "Review the queue"}</h1>
      {!wallet.session ? <p className="mt-3 max-w-xl text-sm text-muted">Connect the allowlisted operator wallet. This page does not keep an operator key.</p> : null}
      {!configured.ok ? <p className="mt-3 text-sm text-muted">{configured.reason}</p> : null}
      <button type="button" className="mt-5 rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper" disabled={busy} onClick={() => void open()}>Load review queue</button>
      <button type="button" className="ml-3 text-sm text-rule" disabled={busy} onClick={() => void readReport()}>Load reports</button>
      {error ? <p className="mt-4 max-w-xl text-sm text-held">{error}</p> : null}
      <section className={`${card} mt-5 max-w-xl`}>
        <p className="font-mono text-sm">{record?.approvalStatus ?? "No queue yet"}</p>
        {queue && queue.length > 0 ? (
          <label className="mt-4 block text-sm">
            Market
            <select value={record?.groupAddress ?? ""} onChange={(event) => {
              setSelected(event.target.value);
              setRulesNote(""); setRiskNote(""); setNormalResolution("");
              setSettlementEvidence(""); setCancellationRules(""); setRulesSource("");
              setDefinitions(["", "", ""]);
            }} className="mt-1 w-full rounded-xl border border-line bg-paper px-3 py-2 text-ink">
              {queue.map((item) => <option key={item.groupAddress} value={item.groupAddress}>{item.name}</option>)}
            </select>
          </label>
        ) : null}
        <Field label="Rules note" value={rulesNote} onChange={setRulesNote} />
        <Field label="Risk note" value={riskNote} onChange={setRiskNote} />
        <Field label="Normal resolution" value={normalResolution} onChange={setNormalResolution} />
        <Field label="Settlement evidence" value={settlementEvidence} onChange={setSettlementEvidence} />
        <Field label="Cancellation rules" value={cancellationRules} onChange={setCancellationRules} />
        <Field label="Rules source" value={rulesSource} onChange={setRulesSource} />
        {definitions.map((definition, index) => (
          <Field key={record?.legAddresses[index] ?? index} label={record?.outcomeLabels[index] ?? `Outcome ${index + 1}`} value={definition} onChange={(value) => setDefinitions((current) => current.map((item, itemIndex) => itemIndex === index ? value : item))} />
        ))}
        <div className="mt-4 flex flex-wrap gap-2">
          <button type="button" className="rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper" disabled={busy} onClick={() => void decide("approved")}>Approve</button>
          <button type="button" className="rounded-2xl border border-line px-4 py-3 text-sm" disabled={busy} onClick={() => void decide("suspended")}>Suspend</button>
        </div>
        <p className="mt-4 text-sm text-muted">Approval publishes a reviewed market. The hosted send configuration controls which market supports trading.</p>
      </section>
      <section className={`${card} mt-3 max-w-xl`}>
        <h2 className="text-sm font-medium">Readiness</h2>
        <dl className="mt-3 space-y-3 text-sm">
          <div className="flex justify-between gap-4"><dt>Read-only health</dt><dd className={readiness?.readOnlyReady ? "" : "text-held"}>{readiness ? readiness.readOnlyReady ? "Pass" : "Held" : "—"}</dd></div>
          <div className="flex justify-between gap-4"><dt>Trading ready</dt><dd className={readiness && !readiness.tradingReady ? "font-mono text-short" : "font-mono"}>{readiness ? readiness.tradingReady ? "yes" : "no" : "—"}</dd></div>
          <div className="flex justify-between gap-4"><dt>Claims ready</dt><dd className={readiness && !readiness.claimsReady ? "font-mono text-short" : "font-mono"}>{readiness ? readiness.claimsReady ? "yes" : "no" : "—"}</dd></div>
        </dl>
        {readiness && readiness.releaseGates.length > 0 ? <ul className="mt-3 space-y-1 text-xs text-muted">{readiness.releaseGates.map((gate) => <li key={gate}>{gate}</li>)}</ul> : null}
        <p className="mt-3 text-xs text-muted">Release gates remain listed. A passing read is not permission to trade or claim.</p>
      </section>
      <section className={`${card} mt-3 max-w-xl`}>
        <h2 className="text-sm font-medium">Receipts by category</h2>
        <ul className="mt-3 space-y-2 font-mono text-sm">
          {(analytics?.activity.categories ?? []).map((item) => (
            <li key={item.category} className="flex justify-between gap-4 border-t border-line py-2"><span>{labels[item.category]}</span><span>{item.swapTransactions}</span></li>
          ))}
        </ul>
        {analytics ? <dl className="mt-4 space-y-2 text-sm">
          <div><dt>Verified claims</dt><dd>{analytics.activity.claimTransactions}</dd></div>
          <div><dt>Recovery sales</dt><dd>{analytics.activity.recoverySales}</dd></div>
          <div><dt>Protocol fees</dt><dd>{analytics.activity.protocolFees?.amount ?? "Unavailable"} micro-mUSDC across {analytics.activity.protocolFeeSwapCount} verified swaps</dd></div>
          <div><dt>Finalized first legs</dt><dd>{analytics.activity.matchedFirstLeg} of {analytics.activity.preparedFirstLeg} preparations</dd></div>
          {analytics.activity.conversionTruncated ? <p className="text-held">Conversion coverage capped.</p> : null}
        </dl> : null}
        <p className="mt-3 text-sm text-muted">Wallet counts describe addresses. Trading volume comes from verified swaps.</p>
        {analytics?.activity.truncated ? <p className="mt-2 text-sm text-held">Coverage capped</p> : null}
      </section>
      {analytics ? <>
        <section className={`${card} mt-3 max-w-3xl`}>
          <h2 className="text-sm font-medium">Basket conversion</h2>
          <p className="mt-2 text-sm text-muted">First-leg preparations in the report window, matched to receipts available now.</p>
          {analytics.activity.conversionMissingPlan > 0 ? <p className="text-sm text-held">{analytics.activity.conversionMissingPlan} preparations lack a verified plan and budget.</p> : null}
          {analytics.activity.conversion.length === 0 ? <p className="mt-2 text-sm text-muted">No preparations with a known budget in this window.</p> : null}
          <ul className="mt-2 space-y-2 text-sm">
            {analytics.activity.conversion.map(row => <li key={`${row.budgetMicro}:${row.category}`} className="border-t border-line py-2">
              <p className="font-medium">{musdc(row.budgetMicro)} mUSDC · {labels[row.category]}</p>
              <p>{row.preparations} preparations · {row.firstSwaps} verified first swaps · {row.completedBaskets} completed baskets</p>
              <p>Completed spend {musdc(row.completedSpendMicro)} mUSDC · Network fees {sol(row.walletFeeLamports)} SOL</p>
              {row.sharedWalletFeeLamports !== "0" ? <p>Shared network fees {sol(row.sharedWalletFeeLamports)} SOL (may also appear in another row)</p> : null}
              <p>Realized collateral {row.realizedCollateralMicro === null ? "unavailable" : `${signedMusdc(row.realizedCollateralMicro)} mUSDC`} · {row.realizedBaskets} of {row.completedBaskets} baskets fully evidenced</p>
            </li>)}
          </ul>
        </section>
        <section className={`${card} mt-3 max-w-3xl`}>
          <h2 className="text-sm font-medium">Observed opportunities</h2>
          <p className="mt-2 text-sm text-muted">{analytics.opportunityCoverage.samples} observations · {analytics.opportunityCoverage.groupsWithSamplingGaps} groups with sampling gaps</p>
          {analytics.opportunityCoverage.truncated ? <p className="text-sm text-held">Observation coverage capped.</p> : null}
          <ul className="mt-2 space-y-1 text-sm">
            {analytics.opportunityCoverage.rows.map(row => <li key={`${row.cohort}:${row.strategy}:${row.budgetMicro}`}>
              {row.cohort === "candidate" ? "Candidate" : "Reviewed"} · {row.strategy.toUpperCase()} · {musdc(row.budgetMicro)} mUSDC
              {row.quotedSamples ? ` · ${row.positiveWindows} positive windows · ${row.sampledPositiveSeconds}s sampled positive` : " · No recorded estimates"}
            </li>)}
          </ul>
          {analytics.opportunityCoverage.feeSensitivity ? <details className="mt-4 text-sm">
            <summary className="cursor-pointer font-medium">Hypothetical routing fees</summary>
            <p className="my-2 text-muted">Based on recorded quote spend. Older observations without spend are unavailable for estimates with a fee.</p>
            <ul className="space-y-1">
              {analytics.opportunityCoverage.feeSensitivity.filter(row => row.quotedSamples > 0).map(row =>
                <li key={`${row.source}:${row.strategy}:${row.budgetMicro}:${row.feeBps}`}>
                  {row.source === "controlled_demo" ? "Controlled" : "Independent"} · {row.strategy.toUpperCase()} · {musdc(row.budgetMicro)} mUSDC · {row.feeBps} bps · {row.positiveWindows} passing windows · {row.sampledPositiveSeconds}s sampled positive
                </li>)}
            </ul>
          </details> : null}
        </section>
      </> : null}
    </Shell>
  );
}

function Field({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <label className="mt-3 block text-sm">
      {label}
      <textarea value={value} onChange={(event) => onChange(event.target.value)} className="mt-1 w-full rounded-xl border border-line bg-paper px-3 py-2 text-ink" />
    </label>
  );
}
