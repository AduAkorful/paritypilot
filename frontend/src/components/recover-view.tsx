"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { RecordedBasketExposure } from "@/components/basket-exposure";
import { Shell } from "@/components/shell";
import { useLiveWallet } from "@/lib/live-session";
import { backendUrl } from "@/lib/backend";
import { musdc, signedMusdc, sol } from "@/lib/money";
import { usePurpose } from "@/lib/purpose";
import { useActionScope } from "@/lib/action-scope";
import { useQuoteClock } from "@/lib/quote-clock";
import { useLoad } from "@/lib/load";
import { inspectTrackedBasket, reconcileTrackedBasket, stopTrackedBasket } from "@/wallet/basket-client";
import { authorizeReduction, prepareReduction } from "@/wallet/manual-trade";
import { readMarketAvailability } from "@/wallet/market-availability";
import { readScannerMarket } from "@/scanner/client";

const action = "rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper";
const quiet = "rounded-2xl border border-line px-4 py-3 text-sm text-muted disabled:cursor-not-allowed disabled:opacity-40";

export function RecoverView() {
  const params = useSearchParams();
  const id = params.get("id");
  const group = params.get("group");
  const [nonce, setNonce] = useState(0);
  const configured = backendUrl();
  const { wallet, matches } = useLiveWallet();
  const beginAction = useActionScope();
  const [busy, setBusy] = useState(false);
  const [reduction, setReduction] = useState<Awaited<ReturnType<typeof prepareReduction>> | null>(null);
  const expired = useQuoteClock(reduction ? reduction.preview.expiresAtMs / 1000 : null);
  const [error, setError] = useState<string | null>(null);
  const names = useLoad(configured.ok && group ? group : null, (signal) => {
    if (!configured.ok || !group) return Promise.reject(new Error("Market names are unavailable."));
    return readScannerMarket({ backend: configured.origin, group, signal });
  });
  const basket = usePurpose("baskets", id ? `${id}:${nonce}` : null, (session) => inspectTrackedBasket(session, id ?? ""));
  const labels = names.phase === "ready" ? names.data.outcomeLabels : ["Leg 1", "Leg 2", "Leg 3"];
  const inspection = basket.state.phase === "ready" ? basket.state.data : null;
  const availability = useLoad(configured.ok && inspection ? inspection.groupAddress : null, signal => {
    if (!configured.ok || !inspection) throw new Error("Market is unavailable.");
    return readMarketAvailability(configured.origin, inspection.groupAddress, signal);
  });
  const interrupted = inspection?.position.unresolved ?? false;
  const partial = inspection?.status === "partial";
  const policy = availability.phase === "ready" ? availability.data : null;
  const resume = partial && !interrupted && !inspection.basket.stopped && policy?.buy.enabled;
  const sales = inspection?.attempts.filter(attempt => attempt.kind === "reduce" && attempt.state === "reconciled") ?? [];
  const sellableLegs = inspection && partial && !interrupted && policy?.reduce.enabled
    ? inspection.position.holdings.flatMap((holding, index) => {
        const quantity = inspection.strategy === "yes" ? holding.yesTokens : holding.noTokens;
        return inspection.basket.legs[index]?.status === "reconciled" && quantity && BigInt(quantity.amount) > 0n
          ? [index as 0 | 1 | 2] : [];
      }) : [];

  const reduce = async (leg?: 0 | 1 | 2) => {
    if (!configured.ok || !wallet.session || !inspection || busy ||
        (leg === undefined ? !sellableLegs.some(index => index === reduction?.preview.legIndex) : !sellableLegs.includes(leg))) return;
    const signal = beginAction();
    setBusy(true);
    setError(null);
    try {
      const authorization = await wallet.executionAuthorization(wallet.session, configured.origin, signal);
      if (leg !== undefined) {
        const prepared = await prepareReduction(authorization.basket, inspection.id, inspection.version, leg);
        if (prepared.preview.marketAddress !== inspection.basket.legs[leg].address ||
            prepared.preview.groupAddress !== inspection.groupAddress) throw new Error("Recovery market changed.");
        if (!signal.aborted) setReduction(prepared);
      } else if (reduction && !expired && reduction.preview.version === inspection.version) {
        await authorizeReduction(authorization.basket, reduction, authorization.signTransaction);
        setReduction(null);
        setNonce(value => value + 1);
      }
    } catch (cause) {
      if (!signal.aborted) setError(cause instanceof Error ? cause.message : "Recovery could not be completed.");
      if (leg === undefined) {
        setReduction(null);
        setNonce(value => value + 1);
      }
    } finally { if (!signal.aborted) setBusy(false); }
  };

  const run = async (kind: "reconcile" | "stop") => {
    if (!configured.ok || !wallet.session || !inspection || busy) return;
    const signal = beginAction();
    setBusy(true);
    setReduction(null);
    setError(null);
    const publicKey = wallet.session.publicKey;
    const kindName = wallet.session.kind;
    const session = {
      backend: configured.origin, wallet: publicKey, signal,
      isCurrent: matches(publicKey, kindName), browser: kindName !== "guest",
      sign: wallet.signBasketMessage,
    };
    try {
      if (kind === "stop") await stopTrackedBasket(session, inspection.id, inspection.version);
      else await reconcileTrackedBasket(session, inspection.id);
      setNonce((value) => value + 1);
    } catch (cause) {
      if (!signal.aborted) setError(cause instanceof Error ? cause.message : "The basket did not change.");
    } finally { if (!signal.aborted) setBusy(false); }
  };

  return (
    <Shell current="Positions" step="rehearse" group={names.phase === "ready" ? { address: names.data.groupAddress, name: names.data.name } : null}>
      <div className="max-w-xl">
        {basket.message ? <p className="text-sm text-muted">{basket.message}</p> : null}
        {!id ? (
          <>
            <h1 className="text-4xl font-medium tracking-tight">Nothing to recover</h1>
            <p className="mt-3 max-w-md text-sm leading-6 text-muted">Open this page from a basket whose signature is missing. It does not invent a spent amount.</p>
            <Link href="/positions" className={`${action} mt-6 inline-block`}>Back to the basket</Link>
          </>
        ) : null}
        {inspection && !interrupted ? (
          <>
            <h1 className="mt-4 text-4xl font-medium tracking-tight">{sales.length ? "Recovery sale reconciled" : partial ? "Incomplete basket" : "Nothing to recover"}</h1>
            <p className="mt-3 text-sm text-muted">{sales.length ? "The sale has finalized. Purchases are closed for this basket." : inspection.recovery}</p>
            {sales.length ? <ul className="mt-3 space-y-2 text-sm">
              {sales.map(attempt => <li key={attempt.id}>{labels[attempt.leg]} · <a className="text-rule" href={`https://explorer.solana.com/tx/${attempt.signature}?cluster=devnet`}>View sale receipt</a></li>)}
            </ul> : null}
          </>
        ) : null}
        {inspection && interrupted ? (
          <>
            <h1 className="text-4xl font-medium tracking-tight">Review the pending transaction</h1>
            <p className="mt-3 text-sm text-muted">{inspection.recovery}</p>
            <div className="mt-6">
              {inspection.basket.legs.map((leg, index) => (
                <div key={leg.address} className="flex items-baseline justify-between gap-4 border-t border-line py-3">
                  <span className="min-w-0 truncate">{labels[index]}</span>
                  <span className={`shrink-0 font-mono text-sm ${leg.status === "unknown" || leg.status === "failed" ? "text-held" : ""}`}>{leg.acquiredMicro ? musdc(leg.acquiredMicro) : leg.status}</span>
                </div>
              ))}
            </div>
            <ul className="mt-4 space-y-2 text-sm">
              {inspection.attempts.map(attempt => <li key={attempt.id}>
                {labels[attempt.leg]} · {attempt.state.replaceAll("_", " ")} ·{" "}
                <a className="text-rule" href={`https://explorer.solana.com/tx/${attempt.signature}?cluster=devnet`}>View recorded signature</a>
              </li>)}
            </ul>
            <button type="button" className={`${action} mt-6`} disabled={busy} onClick={() => void run("reconcile")}>Reconcile the recorded signature</button>
          </>
        ) : null}
        {inspection ? <RecordedBasketExposure position={inspection.position} labels={labels}
          cancellation={names.phase === "ready" ? names.data.review.cancellationRules : undefined} /> : null}
        {inspection ? <section className="mt-8"><h2 className="text-xl font-medium">Choose what to do</h2><div className="mt-3 grid gap-3">
          <div className="rounded-2xl border border-line bg-slip p-4"><h3 className="font-medium">Resume basket</h3><p className="mt-2 text-sm text-muted">Request fresh terms for the remaining legs. Each trade still needs your approval.</p>{resume ? <Link className={`${action} mt-4 inline-block`} href={`/progress?id=${inspection.id}&group=${inspection.groupAddress}`}>Resume basket</Link> : <p className="mt-3 text-sm text-held">{interrupted ? "Reconcile the pending transaction first." : policy?.buy.reason ?? "Resuming is currently unavailable."}</p>}</div>
          <div className="rounded-2xl border border-line bg-slip p-4"><h3 className="font-medium">Reduce exposure</h3><p className="mt-2 text-sm text-muted">Prepare a sale of eligible {(inspection.strategy ?? "no").toUpperCase()} holdings. A finalized sale closes this basket to further purchases.</p><div className="mt-3 flex flex-wrap gap-2">{!reduction ? sellableLegs.map(leg => <button key={inspection.basket.legs[leg].address} type="button" className={quiet} disabled={busy} onClick={() => void reduce(leg)}>Prepare sale · {labels[leg]}</button>) : null}</div>{!sellableLegs.length ? <p className="mt-3 text-sm text-held">{interrupted ? "Reconcile the pending transaction first." : policy?.reduce.reason ?? "A recovery sale is currently unavailable."}</p> : null}</div>
          <div className="rounded-2xl border border-line bg-slip p-4"><h3 className="font-medium">Monitor</h3><p className="mt-2 text-sm text-muted">Return to your positions and keep the current holdings.</p><Link href="/positions" className="mt-3 inline-block text-sm text-rule">View positions →</Link><button type="button" className={`${quiet} ml-4`} onClick={() => void run("stop")} disabled={busy}>Stop purchases</button></div>
        </div></section> : null}
        {reduction ? <section className="mt-5 space-y-2 rounded-2xl border border-rule/40 bg-slip p-5"><h2 className="font-medium">Review recovery sale</h2>
          <p>Sell {musdc(reduction.preview.quantityMicro)} {(inspection?.strategy ?? "no").toUpperCase()} · Minimum proceeds {musdc(reduction.preview.minimumOutputMicro)} mUSDC</p>
          <p>Result at the minimum proceeds {signedMusdc(reduction.preview.estimatedMinimumResultMicro) ?? "unknown cost basis"} · Fee {sol(reduction.preview.networkFeeLamports)} SOL</p>
          <p className="text-sm text-muted">A finalized reduction closes this basket to further purchases.</p>
          {expired ? <p role="status">The recovery quote expired. Prepare a fresh sale.</p> :
            <button type="button" className={action} disabled={busy} onClick={() => void reduce()}>Sign recovery sale</button>}
          <button type="button" className={quiet} disabled={busy} onClick={() => setReduction(null)}>Discard quote</button>
        </section> : null}
        {error ? <p className="mt-3 text-sm text-held">{error}</p> : null}
      </div>
    </Shell>
  );
}

