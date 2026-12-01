"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { SETTLEMENT_MAX_AGE_SECONDS, type TrackedBasket, type TrackedBasketInspection } from "@paritypilot/domain";
import { RecordedBasketExposure } from "@/components/basket-exposure";
import { Shell } from "@/components/shell";
import { useLiveWallet } from "@/lib/live-session";
import { backendUrl } from "@/lib/backend";
import { musdc, signedMusdc, sol } from "@/lib/money";
import { usePurpose } from "@/lib/purpose";
import { inspectTrackedBasket, listTrackedBaskets, reconcileTrackedBasket } from "@/wallet/basket-client";
import { authorizeDevnetLeg, prepareDevnetLeg } from "@/wallet/manual-trade";
import { readMarketAvailability } from "@/wallet/market-availability";
import { readScannerMarket } from "@/scanner/client";
import { useActionScope } from "@/lib/action-scope";
import { useQuoteClock } from "@/lib/quote-clock";
import { useLoad } from "@/lib/load";

const action = "rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper";
const quiet = "rounded-2xl border border-line px-4 py-3 text-sm";

export function ProgressView() {
  const params = useSearchParams();
  const id = params.get("id");
  const group = params.get("group");
  const [nonce, setNonce] = useState(0);
  const configured = backendUrl();
  const names = useLoad(configured.ok && group ? group : null, (signal) => {
    if (!configured.ok || !group) return Promise.reject(new Error("Market names are unavailable."));
    return readScannerMarket({ backend: configured.origin, group, signal });
  });
  const labels = names.phase === "ready" ? names.data.outcomeLabels : ["Leg 1", "Leg 2", "Leg 3"];
  const listed = usePurpose("baskets", id ? null : `list:${nonce}`, (session) => listTrackedBaskets(session));
  const { wallet } = useLiveWallet();
  const opened = usePurpose("baskets", id ? `${id}:${nonce}` : null, async session => {
    const inspection = await inspectTrackedBasket(session, id ?? "");
    if (wallet.session?.kind === "guest" && inspection.status === "pending" && session.isCurrent() && !session.signal.aborted) {
      return reconcileTrackedBasket(session, inspection.id).catch(() => inspection);
    }
    return inspection;
  });
  return (
    <Shell current="Review" step="rehearse" group={names.phase === "ready" ? { address: names.data.groupAddress, name: names.data.name } : null}>
      <div className="max-w-xl">
        {(id ? opened.message : listed.message) ? (
          <>
            <h1 className="text-4xl font-medium tracking-tight">The basket needs a signature</h1>
            <p className="mt-3 text-sm text-muted">{id ? opened.message : listed.message}</p>
            {(id ? opened.message : listed.message) === "This read needs your signature." ? <button type="button" className={`${action} mt-6`} onClick={id ? opened.signIn : listed.signIn}>Sign the basket read</button> : <Link href="/wallet?from=/progress" className={`${action} mt-6 inline-block`}>Open a wallet</Link>}
          </>
        ) : null}
        {(id ? opened.state.phase : listed.state.phase) === "loading" ? <p className="text-sm text-muted">Reading the basket.</p> : null}
        {listed.state.phase === "error" ? <p className="text-sm text-held">{listed.state.message}</p> : null}
        {opened.state.phase === "error" ? <p className="text-sm text-held">{opened.state.message}</p> : null}
        {listed.state.phase === "ready" && !id ? <BasketList baskets={listed.state.data.baskets} /> : null}
        {opened.state.phase === "ready" && id ? (
          <BasketBody key={`${opened.state.data.wallet}:${group}:${id}:${opened.state.data.version}`} inspection={opened.state.data} labels={labels} cancellation={names.phase === "ready" ? names.data.review.cancellationRules : undefined} onChange={() => setNonce((value) => value + 1)} />
        ) : null}
      </div>
    </Shell>
  );
}

function BasketList({ baskets }: { baskets: TrackedBasket[] }) {
  if (baskets.length === 0) {
    return (
      <>
        <h1 className="text-4xl font-medium tracking-tight">No basket is recorded</h1>
        <Link href="/scanner" className={`${action} mt-6 inline-block`}>Open the scanner</Link>
      </>
    );
  }
  return (
    <>
      <h1 className="text-4xl font-medium tracking-tight">Recorded baskets</h1>
      <ul className="mt-6">
        {baskets.map((basket) => (
          <li key={basket.id} className="border-t border-line py-3">
            <Link href={`/progress?id=${basket.id}&group=${basket.groupAddress}`} className="flex items-baseline justify-between gap-4">
              <span className="min-w-0 truncate">{basket.status}</span>
              <span className="shrink-0 font-mono text-sm">{musdc(basket.budgetMicro)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}

function BasketBody({ inspection, labels, cancellation, onChange }: { inspection: TrackedBasketInspection; labels: string[]; cancellation?: string; onChange: () => void }) {
  const { wallet, matches } = useLiveWallet();
  const configured = backendUrl();
  const beginAction = useActionScope();
  const capability = useLoad(configured.ok ? configured.origin : null, async signal => {
    if (!configured.ok) return false;
    if (process.env.NEXT_PUBLIC_HOSTED_DEVNET_EXECUTION === "1") {
      return (await readMarketAvailability(configured.origin, inspection.groupAddress, signal)).buy.enabled;
    }
    const response = await fetch(`${configured.origin}/capabilities`, { signal, cache: "no-store" });
    if (!response.ok) return false;
    const data: { manualTrade?: unknown } = await response.json();
    return data.manualTrade === true;
  });
  const canPrepare = capability.phase === "ready" && capability.data && !inspection.basket.stopped && !inspection.position.unresolved;
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [prepared, setPrepared] = useState<Awaited<ReturnType<typeof prepareDevnetLeg>> | null>(null);
  const quoteExpired = useQuoteClock(prepared ? prepared.preview.expiresAtMs / 1000 : null);
  const positionExpired = useQuoteClock(inspection.position.observedAtUnix + SETTLEMENT_MAX_AGE_SECONDS);
  const legs = inspection.basket.legs;
  const current = legs.findIndex((leg) => leg.status !== "reconciled");
  const finished = current === -1;
  const active = finished ? 2 : current;
  const title = finished ? "All three legs reconciled" : legs[active]?.status === "unknown" ? `${labels[active]} needs reconciliation` : legs[active]?.status === "submitted" || legs[active]?.status === "confirmed" ? `${labels[active]} is waiting on confirmation` : `Approve ${labels[active]}`;
  const needsRecovery = inspection.status === "partial" || legs.some(leg => leg.status === "unknown" || leg.status === "failed");

  const prepare = async (leg: 0 | 1 | 2) => {
    if (!canPrepare || !configured.ok || !wallet.session || busy) return;
    setBusy(true);
    setError(null);
    const signal = beginAction();
    try {
      const authorization = wallet.executionAuthorization(wallet.session, configured.origin, signal);
      const next = await prepareDevnetLeg(authorization.basket, inspection.id, inspection.version, leg);
      setPrepared(next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The leg was not prepared.");
    } finally {
      setBusy(false);
    }
  };

  const sign = async () => {
    if (!prepared || quoteExpired || Date.now() >= prepared.preview.expiresAtMs || !canPrepare || !configured.ok || !wallet.session || busy) return;
    setBusy(true);
    setError(null);
    const signal = beginAction();
    try {
      const authorization = wallet.executionAuthorization(wallet.session, configured.origin, signal);
      await authorizeDevnetLeg(authorization.basket, prepared, authorization.isCurrent, authorization.signTransaction);
      setPrepared(null);
      onChange();
    } catch (cause) {
      setPrepared(null);
      onChange();
      setError(cause instanceof Error ? cause.message : "Check the recorded attempt before trying again.");
    } finally {
      setBusy(false);
    }
  };

  const reconcile = async () => {
    if (!configured.ok || !wallet.session || busy) return;
    setBusy(true);
    setError(null);
    const signal = beginAction();
    const publicKey = wallet.session.publicKey;
    const kind = wallet.session.kind;
    try {
      await reconcileTrackedBasket({
        backend: configured.origin, wallet: publicKey, signal,
        isCurrent: matches(publicKey, kind),
        sign: wallet.signBasketMessage,
      }, inspection.id);
      onChange();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The signature was not reconciled.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <ol className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px] text-muted">
        {legs.map((leg, index) => (
          <li key={leg.address} className={`max-w-full truncate ${index === active && !finished ? "text-ink" : ""}`}>
            {index + 1} {labels[index]} · {leg.status.replaceAll("_", " ")}
            <p>NO held {positionExpired ? "unavailable" : musdc(inspection.position.holdings[index]?.noTokens?.amount) ?? "unavailable"} · Cost {positionExpired ? "unavailable" : musdc(inspection.position.holdings[index]?.remainingCost?.amount) ?? "unavailable"}</p>
          </li>
        ))}
      </ol>
      <h1 className="mt-4 text-4xl font-medium tracking-tight">{title}</h1>
      <p className="mt-3 text-sm text-muted">{inspection.recovery}</p>
      {!canPrepare ? <p className="text-sm text-muted">Trade preparation is unavailable in this session.</p> : null}
      {inspection.status === "partial" || inspection.position.unresolved ? (
        <div className="mt-3 text-sm text-held">
          <p>{inspection.position.unresolved ? "A transaction is awaiting reconciliation." : "This basket holds an incomplete position."}</p>
        </div>
      ) : null}
      <RecordedBasketExposure position={inspection.position} labels={labels} cancellation={cancellation} />
      {inspection.receipts && inspection.attempts.length ? <dl className="mt-4 grid gap-2 text-sm">
        <div><dt>Verified acquisition cost</dt><dd>{musdc(inspection.receipts.acquisitionMicro) ?? "Unavailable"} mUSDC</dd></div>
        <div><dt>Recovery proceeds</dt><dd>{musdc(inspection.receipts.reductionMicro) ?? "Unavailable"} mUSDC</dd></div>
        <div><dt>Claim proceeds</dt><dd>{musdc(inspection.receipts.claimMicro) ?? "Unavailable"} mUSDC</dd></div>
        <div><dt>Realized on sold or claimed lots</dt><dd>{signedMusdc(inspection.receipts.realizedMicro) ?? "Unavailable"} mUSDC</dd></div>
        <div><dt>Network fees</dt><dd>{sol(inspection.receipts.feeLamports)} SOL · Shared fees {sol(inspection.receipts.sharedFeeLamports)} SOL</dd></div>
      </dl> : null}
      {inspection.attempts.length ? (
        <ul className="mt-3 space-y-2 text-sm">
          {inspection.attempts.map(attempt => <li key={attempt.id}>
            {labels[attempt.leg]} · {attempt.kind === "reduce" ? "Recovery sale · " : ""}{attempt.state.replaceAll("_", " ")} ·{" "}
            <a className="text-rule" href={`https://explorer.solana.com/tx/${attempt.signature}?cluster=devnet`}>View signature</a>
          </li>)}
        </ul>
      ) : null}
      {prepared ? (
        <dl className="mt-6 space-y-2 font-mono text-sm">
          <div className="flex justify-between gap-4"><dt className="text-muted">Trading cutoff</dt><dd>{new Date(prepared.preview.cutoffUnix * 1000).toISOString()}</dd></div>
          <div className="flex justify-between gap-4"><dt className="text-muted">Spend</dt><dd>{musdc(prepared.preview.inputMicro) ?? "—"}</dd></div>
          <div className="flex justify-between gap-4"><dt className="text-muted">Minimum NO</dt><dd>{musdc(prepared.preview.minimumOutputMicro) ?? "—"}</dd></div>
          <div className="flex justify-between gap-4"><dt className="text-muted">Network fee</dt><dd>{sol(prepared.preview.networkFeeLamports) ?? "—"} SOL</dd></div>
          <div className="flex justify-between gap-4"><dt className="text-muted">Account rent</dt><dd>{sol(prepared.preview.accountRentLamports) ?? "—"} SOL</dd></div>
        </dl>
      ) : null}
      <div className="mt-6 flex flex-wrap gap-2">
        {canPrepare && !finished && !prepared && (legs[active]?.status === "ready" || legs[active]?.status === "awaiting_signature") ? (
          <button type="button" className={action} disabled={busy} onClick={() => void prepare(active as 0 | 1 | 2)}>Approve {labels[active]} only</button>
        ) : null}
        {prepared && !quoteExpired && canPrepare ? <button type="button" className={action} disabled={busy} onClick={() => void sign()}>Sign this leg</button> : null}
        {prepared ? <button type="button" className={quiet} disabled={busy} onClick={() => setPrepared(null)}>{quoteExpired ? "Discard expired quote" : "Discard preview"}</button> : null}
        {!finished && ["submitted", "unknown", "confirmed"].includes(legs[active]?.status ?? "") ? (
          <button type="button" className={action} disabled={busy} onClick={() => void reconcile()}>Reconcile the recorded signature</button>
        ) : null}
        {needsRecovery ? <Link href={`/recover?id=${inspection.id}&group=${inspection.groupAddress}`} className={action}>Open recovery</Link> : null}
        {legs.map((leg, index) => leg.status === "reconciled" ? (
          <Link key={leg.address} href={`/settle?group=${inspection.groupAddress}&market=${leg.address}&leg=${index}`} className={quiet}>Settlement · {labels[index]}</Link>
        ) : null)}
        <Link href="/wallet?from=/progress" className={quiet}>Switch wallet</Link>
      </div>
      {error ? <p className="mt-4 text-sm text-held">{error}</p> : null}
    </>
  );
}
