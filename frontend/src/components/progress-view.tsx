"use client";

import Link from "next/link";
import { WalletDialogButton } from "@/components/wallet-dialog";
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
import { authorizeAtomicBasket, authorizeDevnetLeg, prepareAtomicBasket, prepareDevnetLeg } from "@/wallet/manual-trade";
import { readMarketAvailability } from "@/wallet/market-availability";
import { readScannerMarket } from "@/scanner/client";
import { useActionScope } from "@/lib/action-scope";
import { useQuoteClock } from "@/lib/quote-clock";
import { useLoad } from "@/lib/load";
import { marketHasSettled } from "@/wallet/progress-presentation";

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
            <h1 className="text-4xl font-medium tracking-tight">Open your basket</h1>
            <p className="mt-3 text-sm text-muted">{id ? opened.message : listed.message}</p>
            <WalletDialogButton className={`${action} mt-6 inline-block`}>Open wallet</WalletDialogButton>
          </>
        ) : null}
        {(id ? opened.state.phase : listed.state.phase) === "loading" ? <p className="text-sm text-muted">Reading the basket.</p> : null}
        {listed.state.phase === "error" ? <p className="text-sm text-held">{listed.state.message}</p> : null}
        {opened.state.phase === "error" ? <p className="text-sm text-held">{opened.state.message}</p> : null}
        {listed.state.phase === "ready" && !id ? <BasketList baskets={listed.state.data.baskets} /> : null}
        {opened.state.phase === "ready" && id ? (
          <BasketBody key={`${opened.state.data.wallet}:${group}:${id}:${opened.state.data.version}`} inspection={opened.state.data} market={names.phase === "ready" ? names.data : null} labels={labels} cancellation={names.phase === "ready" ? names.data.review.cancellationRules : undefined} lifecycle={names.phase === "ready" ? names.data.lifecycle : undefined} onChange={() => setNonce((value) => value + 1)} />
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

function BasketBody({ inspection, market, labels, cancellation, lifecycle, onChange }: { inspection: TrackedBasketInspection; market: import("@paritypilot/domain").ScannerMarket | null; labels: string[]; cancellation?: string; lifecycle?: import("@/wallet/progress-presentation").ProgressLifecycle; onChange: () => void }) {
  const { wallet, matches } = useLiveWallet();
  const configured = backendUrl();
  const beginAction = useActionScope();
  const capability = useLoad(configured.ok ? configured.origin : null, async signal => {
    if (!configured.ok) return { buy: false, atomic: false, atomicExit: false, reason: null };
    if (process.env.NEXT_PUBLIC_HOSTED_DEVNET_EXECUTION === "1") {
      const result = await readMarketAvailability(configured.origin, inspection.groupAddress, signal);
      return { buy: result.buy.enabled, atomic: result.atomicBuy?.enabled === true, atomicExit: result.atomicExit?.enabled === true, reason: result.atomicBuy?.reason ?? null };
    }
    const response = await fetch(`${configured.origin}/capabilities`, { signal, cache: "no-store" });
    if (!response.ok) return { buy: false, atomic: false, atomicExit: false, reason: null };
    const data: { manualTrade?: unknown } = await response.json();
    return { buy: data.manualTrade === true, atomic: false, atomicExit: false, reason: null };
  });
  const settled = marketHasSettled(lifecycle);
  const verifiedYesCancellation = inspection.strategy === "yes" && lifecycle === "cancelled" &&
    market?.review.resolutionModel === "exactly_one_yes_all_no_on_cancellation" &&
    market.legsFinalized?.length === 3 && market.legsFinalized.every(Boolean) &&
    market.legsWinningSides?.length === 3 && market.legsWinningSides.every(side => side === "no");
  const canPrepare = capability.phase === "ready" && capability.data.buy && !inspection.basket.stopped && !inspection.position.unresolved && !settled;
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [atomic, setAtomic] = useState<Awaited<ReturnType<typeof prepareAtomicBasket>> | null>(null);
  const atomicExpired = useQuoteClock(atomic ? atomic.preview.approveByMs / 1000 : null);
  const canPrepareAtomic = canPrepare && capability.phase === "ready" && capability.data.atomic &&
    !!market && market.groupAddress === inspection.groupAddress && inspection.basket.legs.every(leg => leg.status === "ready");
  const [prepared, setPrepared] = useState<Awaited<ReturnType<typeof prepareDevnetLeg>> | null>(null);
  const quoteExpired = useQuoteClock(prepared ? prepared.preview.expiresAtMs / 1000 : null);
  const positionExpired = useQuoteClock(inspection.position.observedAtUnix + SETTLEMENT_MAX_AGE_SECONDS);
  const legs = inspection.basket.legs;
  const current = legs.findIndex((leg) => leg.status !== "reconciled");
  const finished = current === -1;
  const canPrepareExit = finished && !inspection.basket.stopped && !settled && !inspection.position.unresolved &&
    capability.phase === "ready" && capability.data.atomicExit && market?.groupAddress === inspection.groupAddress;
  const active = finished ? 2 : current;
  const title = settled ? "Market settled" : finished ? "Basket complete" : legs[active]?.status === "unknown" ? `${labels[active]} needs reconciliation` : legs[active]?.status === "submitted" || legs[active]?.status === "confirmed" ? `${labels[active]} is waiting on confirmation` : `Prepare ${labels[active]}`;
  const needsRecovery = inspection.status === "partial" || legs.some(leg => leg.status === "unknown" || leg.status === "failed");

  const executeAtomic = async (selling = false) => {
    if (!(selling ? canPrepareExit : canPrepareAtomic) || !configured.ok || !wallet.session || !market || busy) return;
    const authorization = await wallet.executionAuthorization(wallet.session, configured.origin, beginAction());
    setBusy(true);
    setError(null);
    try {
      if (atomic && Boolean(atomic.selling) === selling && !atomicExpired) {
        await authorizeAtomicBasket(authorization.basket, inspection.id, atomic, authorization.isCurrent, authorization.signTransaction);
        setAtomic(null);
        onChange();
      } else {
        setAtomic(await prepareAtomicBasket(authorization.basket, inspection.id, inspection.version, {
          strategy: inspection.strategy ?? "no", group: inspection.groupAddress, budget: inspection.budgetMicro,
          markets: inspection.basket.legs.map(leg => leg.address), authority: market.review.authority,
        }, selling));
      }
    } catch (cause) {
      setAtomic(null);
      if (atomic) onChange();
      setError(cause instanceof Error ? cause.message : "Check the basket before retrying.");
    } finally { setBusy(false); }
  };

  const prepare = async (leg: 0 | 1 | 2) => {
    if (!canPrepare || !configured.ok || !wallet.session || busy) return;
    setAtomic(null);
    setBusy(true);
    setError(null);
    const signal = beginAction();
    try {
      const authorization = await wallet.executionAuthorization(wallet.session, configured.origin, signal);
      const next = await prepareDevnetLeg(authorization.basket, inspection.id, inspection.version, leg, inspection.strategy);
      if (!market || market.groupAddress !== inspection.groupAddress || next.preview.groupAddress !== market.groupAddress ||
          next.preview.marketAddress !== inspection.basket.legs[leg].address || next.preview.creatorAuthority !== market.review.authority) {
        throw new Error("Prepared leg does not match the reviewed market.");
      }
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
      const authorization = await wallet.executionAuthorization(wallet.session, configured.origin, signal);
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
        isCurrent: matches(publicKey, kind), browser: kind !== "guest",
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
      <p className="text-sm text-rule">Basket progress · Devnet</p>
      <h1 className="mt-2 text-3xl font-medium tracking-tight">{title}</h1>
      <p className="mt-3 text-sm text-muted">{settled ? `${lifecycle === "cancelled" ? "The market was cancelled." : "The market has resolved."} No further basket legs can be traded. Review settlement links and receipts below.` : inspection.recovery}</p>
      <ol className="mt-6 grid gap-2 sm:grid-cols-3">
        {legs.map((leg, index) => (
          <li key={leg.address} className={`min-w-0 rounded-xl border p-3 text-sm ${index === active && !finished ? "border-rule" : "border-line"}`}>
            <p className="font-medium">{index + 1}. {labels[index]}</p><p className="mt-1 text-xs text-muted">{leg.status.replaceAll("_", " ")}</p>
            <p className="mt-3 text-xs text-muted">{(inspection.strategy ?? "no").toUpperCase()} held {positionExpired ? "unavailable" : musdc((inspection.strategy === "yes" ? inspection.position.holdings[index]?.yesTokens : inspection.position.holdings[index]?.noTokens)?.amount) ?? "unavailable"}</p><p className="mt-1 text-xs text-muted">Cost {positionExpired ? "unavailable" : musdc(inspection.position.holdings[index]?.remainingCost?.amount) ?? "unavailable"} mUSDC</p>
          </li>
        ))}
      </ol>
      {!canPrepare && !settled ? <p className="text-sm text-muted">Trade preparation is unavailable in this session.</p> : null}
      {!settled && (inspection.status === "partial" || inspection.position.unresolved) ? (
        <div className="mt-3 text-sm text-held">
          <p>{inspection.position.unresolved ? "A transaction is awaiting reconciliation." : "This basket holds an incomplete position."}</p>
        </div>
      ) : null}
      {settled ? <section className="mt-4 rounded-2xl border border-line p-4 text-sm"><h2 className="font-medium">Settlement treatment</h2><p className="mt-2 text-muted">{verifiedYesCancellation ? "The market was cancelled. All three legs resolved NO, so the remaining YES holdings pay 0 mUSDC." : cancellation ?? "Review the finalized market outcome and claim receipts below."}</p></section> : <RecordedBasketExposure position={inspection.position} labels={labels} cancellation={cancellation} />}
      {inspection.receipts && inspection.attempts.length ? <dl className="mt-4 grid gap-2 text-sm">
        <div><dt>Verified acquisition cost</dt><dd>{musdc(inspection.receipts.acquisitionMicro) ?? "Unavailable"} mUSDC</dd></div>
        <div><dt>Recovery proceeds</dt><dd>{musdc(inspection.receipts.reductionMicro) ?? "Unavailable"} mUSDC</dd></div>
        <div><dt>Claim proceeds</dt><dd>{musdc(inspection.receipts.claimMicro) ?? "Unavailable"} mUSDC</dd></div>
        <div><dt>Realized on sold, claimed or settled losing holdings</dt><dd>{signedMusdc(inspection.receipts.realizedMicro) ?? "Unavailable"} mUSDC</dd></div>
        <div><dt>Network fees</dt><dd>{sol(inspection.receipts.feeLamports)} SOL · Shared fees {sol(inspection.receipts.sharedFeeLamports)} SOL</dd></div>
      </dl> : null}
      {inspection.attempts.length ? (
        <ul className="mt-3 space-y-2 text-sm">
          {[...new Set(inspection.attempts.map(attempt => attempt.signature))].map(signature => {
            const effects = inspection.attempts.filter(attempt => attempt.signature === signature);
            const first = effects[0]!;
            const receipt = <a className="text-rule" href={`https://explorer.solana.com/tx/${signature}?cluster=devnet`}>{signature}</a>;
            return <li key={signature} className="break-all">{effects.length === 1 ? <>
              {labels[first.leg]} · {first.kind === "reduce" ? "Recovery sale · " : ""}{first.state.replaceAll("_", " ")} · {receipt}
            </> : <details>
              <summary>Three-leg transaction · {first.state.replaceAll("_", " ")}</summary>
              {receipt}
              <ul className="mt-2">{effects.map(effect => <li key={effect.id}>{labels[effect.leg]} · {effect.state.replaceAll("_", " ")}</li>)}</ul>
            </details>}</li>;
          })}
        </ul>
      ) : null}
      {canPrepareAtomic && !prepared ? <section className="mt-5 rounded-xl border border-line p-4">
        <h2 className="font-medium">One transaction approval</h2>
        {atomic && !atomicExpired ? <dl className="my-3 space-y-1 text-sm">
          <div>Spend {musdc(atomic.preview.spendMicro)} mUSDC</div>
          <div>Lowest normal payout {musdc(atomic.preview.protectedPayoutMicro)} mUSDC</div>
          <div>Network fee {sol(atomic.preview.networkFeeLamports)} SOL · Rent {sol(atomic.preview.accountRentLamports)} SOL</div>
          {atomic.preview.legs.map((leg, index) => <div key={leg.market}>{labels[index]} · Spend {musdc(leg.inputMicro)} mUSDC · Minimum {musdc(leg.minimumOutputMicro)} {atomic.preview.strategy.toUpperCase()}</div>)}
        </dl> : null}
        {inspection.strategy === "yes" ? <p className="my-2 text-sm text-held">If this market is cancelled, your YES basket pays 0 mUSDC.</p> : null}
        <button type="button" className={action} disabled={busy} onClick={() => void executeAtomic()}>{atomic && !atomicExpired ? "Approve all three buys" : "Prepare all three buys"}</button>
      </section> : null}
      {canPrepareExit ? <section className="mt-5 rounded-xl border border-line p-4">
        <h2 className="font-medium">Close basket</h2>
        <p className="mt-2 text-sm text-muted">Sell the holdings attributed to this basket in one transaction.</p>
        {atomic?.selling && !atomicExpired ? <dl className="my-3 space-y-1 text-sm">
          <div>Minimum total proceeds {musdc(atomic.preview.protectedPayoutMicro)} mUSDC</div>
          <div>Network fee {sol(atomic.preview.networkFeeLamports)} SOL</div>
          {atomic.preview.legs.map((leg, index) => <div key={leg.market}>{labels[index]} · Sell {musdc(leg.inputMicro)} {atomic.preview.strategy.toUpperCase()} · Minimum proceeds {musdc(leg.minimumOutputMicro)} mUSDC</div>)}
        </dl> : null}
        <button type="button" className={action} disabled={busy} onClick={() => void executeAtomic(true)}>
          {atomic?.selling && !atomicExpired ? "Approve basket sale" : "Prepare basket sale"}
        </button>
      </section> : null}
      {prepared ? (
        <div className="mt-6 rounded-2xl border border-line bg-slip p-5"><h2 className="font-medium">Review this transaction</h2><p className="mt-2 text-sm text-muted">Your wallet will ask you to approve this leg. These terms expire shortly.</p>{inspection.strategy === "yes" ? <p className="mt-2 text-sm text-held">If this market is cancelled, your YES holdings pay 0 mUSDC.</p> : null}<dl className="mt-4 space-y-2 font-mono text-sm">
          <div className="flex justify-between gap-4"><dt className="text-muted">Trading cutoff</dt><dd>{new Date(prepared.preview.cutoffUnix * 1000).toISOString()}</dd></div>
          <div className="flex justify-between gap-4"><dt className="text-muted">Spend</dt><dd>{musdc(prepared.preview.inputMicro) ?? "—"} mUSDC</dd></div>
          <div className="flex justify-between gap-4"><dt className="text-muted">Minimum {(inspection.strategy ?? "no").toUpperCase()}</dt><dd>{musdc(prepared.preview.minimumOutputMicro) ?? "—"}</dd></div>
          <div className="flex justify-between gap-4"><dt className="text-muted">Network fee</dt><dd>{sol(prepared.preview.networkFeeLamports) ?? "—"} SOL</dd></div>
          <div className="flex justify-between gap-4"><dt className="text-muted">Account rent</dt><dd>{sol(prepared.preview.accountRentLamports) ?? "—"} SOL</dd></div>
        </dl></div>
      ) : null}
      <div className="mt-6 flex flex-wrap gap-2">
        {canPrepare && !finished && !prepared && (legs[active]?.status === "ready" || legs[active]?.status === "awaiting_signature") ? (
          <button type="button" className={action} disabled={busy} onClick={() => void prepare(active as 0 | 1 | 2)}>{busy ? "Preparing…" : `Prepare ${labels[active]}`}</button>
        ) : null}
        {prepared && !quoteExpired && canPrepare ? <button type="button" className={action} disabled={busy} onClick={() => void sign()}>{busy ? "Waiting for wallet…" : "Sign transaction"}</button> : null}
        {prepared ? <button type="button" className={quiet} disabled={busy} onClick={() => setPrepared(null)}>{quoteExpired ? "Discard expired quote" : "Discard preview"}</button> : null}
        {inspection.position.unresolved || (!finished && ["submitted", "unknown", "confirmed"].includes(legs[active]?.status ?? "")) ? (
          <button type="button" className={action} disabled={busy} onClick={() => void reconcile()}>Reconcile the recorded signature</button>
        ) : null}
        {needsRecovery ? <Link href={`/recover?id=${inspection.id}&group=${inspection.groupAddress}`} className={action}>Open recovery</Link> : null}
        {finished ? <Link href="/positions" className={action}>View positions</Link> : null}
        {legs.map((leg, index) => leg.status === "reconciled" && !verifiedYesCancellation && (inspection.strategy !== "yes" || lifecycle !== "resolved" || market?.winningLeg === index) ? (
          <Link key={leg.address} href={`/settle?group=${inspection.groupAddress}&market=${leg.address}&leg=${index}`} className={quiet}>Settlement · {labels[index]}</Link>
        ) : null)}
        <WalletDialogButton className={quiet}>Switch wallet</WalletDialogButton>
      </div>
      {error ? <p className="mt-4 text-sm text-held">{error}</p> : null}
    </>
  );
}
