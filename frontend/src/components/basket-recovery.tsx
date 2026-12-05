"use client";

import { useState } from "react";
import type { TrackedBasketInspection } from "@paritypilot/domain";
import { outcomeClass } from "@/components/parity-bar";
import { useActionScope } from "@/lib/action-scope";
import { backendUrl } from "@/lib/backend";
import { useLiveWallet } from "@/lib/live-session";
import { useLoad } from "@/lib/load";
import { shares, signedUsdMicro, sol, surplusTone, usdMicro } from "@/lib/money";
import { useQuoteClock } from "@/lib/quote-clock";
import { reconcileTrackedBasket, stopTrackedBasket } from "@/wallet/basket-client";
import { authorizeReduction, prepareReduction } from "@/wallet/manual-trade";
import { readMarketAvailability } from "@/wallet/market-availability";

type Leg = 0 | 1 | 2;

/**
 * Selling back and stopping for one basket. Callers must remount it (React `key`) whenever the basket's version
 * changes, so a prepared sale never outlives the state it was quoted against.
 */
export function useBasketRecovery({ inspection, onChange }: { inspection: TrackedBasketInspection; onChange: () => void }) {
  const configured = backendUrl();
  const { wallet, matches } = useLiveWallet();
  const beginAction = useActionScope();
  const [busy, setBusy] = useState(false);
  const [reduction, setReduction] = useState<Awaited<ReturnType<typeof prepareReduction>> | null>(null);
  const expired = useQuoteClock(reduction ? reduction.preview.expiresAtMs / 1000 : null);
  const [error, setError] = useState<string | null>(null);
  const availability = useLoad(configured.ok ? inspection.groupAddress : null, signal => {
    if (!configured.ok) throw new Error("Market is unavailable.");
    return readMarketAvailability(configured.origin, inspection.groupAddress, signal);
  });
  const interrupted = inspection.position.unresolved;
  const partial = inspection.status === "partial";
  const policy = availability.phase === "ready" ? availability.data : null;
  const resume = partial && !interrupted && !inspection.basket.stopped && policy?.buy.enabled === true;
  const sales = inspection.attempts.filter(attempt => attempt.kind === "reduce" && attempt.state === "reconciled");
  // An outcome position has no single transaction that unwinds it, so its holdings are sold one at a time even when complete.
  const sellable = partial || (inspection.targetLeg != null && inspection.status === "complete");
  const sellableLegs: Leg[] = sellable && !interrupted && policy?.reduce.enabled
    ? inspection.position.holdings.flatMap((holding, index) => {
        const quantity = inspection.strategy === "yes" ? holding.yesTokens : holding.noTokens;
        return inspection.basket.legs[index]?.status === "reconciled" && quantity && BigInt(quantity.amount) > 0n
          ? [index as Leg] : [];
      }) : [];

  const reduce = async (leg?: Leg) => {
    if (!configured.ok || !wallet.session || busy ||
        (leg === undefined ? !sellableLegs.some(index => index === reduction?.preview.legIndex) : !sellableLegs.includes(leg))) return;
    const signal = beginAction();
    setBusy(true);
    setError(null);
    try {
      const authorization = await wallet.executionAuthorization(wallet.session, configured.origin, signal);
      if (leg !== undefined) {
        const prepared = await prepareReduction(authorization.basket, inspection.id, inspection.version, leg);
        if (prepared.preview.marketAddress !== inspection.basket.legs[leg].address ||
            prepared.preview.groupAddress !== inspection.groupAddress) throw new Error("The market for this sale changed. Nothing was sent.");
        if (!signal.aborted) setReduction(prepared);
      } else if (reduction && !expired && reduction.preview.version === inspection.version) {
        await authorizeReduction(authorization.basket, reduction, authorization.signTransaction);
        setReduction(null);
        onChange();
      }
    } catch (cause) {
      if (!signal.aborted) setError(cause instanceof Error ? cause.message : "The sale could not be completed.");
      if (leg === undefined) {
        setReduction(null);
        onChange();
      }
    } finally { if (!signal.aborted) setBusy(false); }
  };

  const run = async (kind: "reconcile" | "stop") => {
    if (!configured.ok || !wallet.session || busy) return;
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
      onChange();
    } catch (cause) {
      if (!signal.aborted) setError(cause instanceof Error ? cause.message : "The basket did not change.");
    } finally { if (!signal.aborted) setBusy(false); }
  };

  return {
    availability, policy, interrupted, partial, sellable, resume, sales, sellableLegs, busy, error, reduction, expired,
    prepareSale: (leg: Leg) => reduce(leg),
    approveSale: () => reduce(),
    discardSale: () => setReduction(null),
    stop: () => run("stop"),
  };
}

export type BasketRecoveryState = ReturnType<typeof useBasketRecovery>;

/** Why selling back is not on offer right now, or null when it is. */
export function sellBlockedReason(recovery: BasketRecoveryState): string | null {
  if (recovery.sellableLegs.length) return null;
  if (recovery.interrupted) return "A transaction is still being confirmed. Check its status first.";
  if (recovery.availability.phase === "loading" || recovery.availability.phase === "idle") return "Checking whether selling back is available…";
  return recovery.policy?.reduce.reason ?? "Selling back is not available right now.";
}

/** Pick a holding, see the sale's terms and result, then approve. One outcome is sold per transaction. */
export function SellBackPanel({ recovery, inspection, labels, locked }: {
  recovery: BasketRecoveryState; inspection: TrackedBasketInspection; labels: string[]; locked: boolean;
}) {
  const side = (inspection.strategy ?? "no").toUpperCase();
  const { reduction, expired } = recovery;
  const disabled = recovery.busy || locked;
  const blocked = sellBlockedReason(recovery);
  const result = reduction?.preview.estimatedMinimumResultMicro ?? null;
  const tone = surplusTone(result);
  return (
    <div className="bx-step" aria-live="polite">
      {!reduction ? <>
        {blocked ? <p className="bx-warn">{blocked}</p> : <p className="bx-note">Each outcome is sold in its own transaction. You see the amount and the result before you approve.</p>}
        {recovery.sellableLegs.map(leg => (
          <button key={inspection.basket.legs[leg].address} type="button" className={`btn btn-ghost btn-sm bx-wide bx-sell ${outcomeClass(leg)}`} disabled={disabled} onClick={() => void recovery.prepareSale(leg)}>
            <i className="dot" />{recovery.busy ? "Getting a quote…" : `Get a sale quote · ${side} ${labels[leg]}`}
          </button>
        ))}
      </> : (
        <>
          <p className="bx-note">Sell {side} {labels[reduction.preview.legIndex] ?? "holding"} back at today&rsquo;s price.</p>
          <dl className="bx-terms">
            <div><dt>You sell</dt><dd className="num">{shares(reduction.preview.quantityMicro) ?? "—"} {side} shares</dd></div>
            <div><dt>You get at least</dt><dd className="num">{usdMicro(reduction.preview.minimumOutputMicro)}</dd></div>
            <div><dt>Result at that amount</dt><dd className={`num ${tone === "text-surplus" ? "profit" : tone === "text-short" ? "loss" : ""}`}>{signedUsdMicro(result) ?? "Cost unknown"}</dd></div>
            <div><dt>Network fee</dt><dd className="num">{sol(reduction.preview.networkFeeLamports)} SOL</dd></div>
          </dl>
          {expired ? <p className="bx-note" role="status">This sale quote expired. Nothing was sent. Get a fresh one.</p> : (
            <button type="button" className="btn btn-buy" disabled={disabled} onClick={() => void recovery.approveSale()}>
              {recovery.busy ? "Waiting for wallet…" : `Approve sale · get at least ${usdMicro(reduction.preview.minimumOutputMicro) ?? "—"}`}
            </button>
          )}
          <button type="button" className="bx-quiet" disabled={disabled} onClick={recovery.discardSale}>{expired ? "Discard expired quote" : "Discard this quote"}</button>
        </>
      )}
      <p className="bx-note">A confirmed sale closes this {inspection.targetLeg != null ? "position" : "basket"} to further buys.</p>
      {recovery.error ? <p role="alert" className="bx-error">{recovery.error}</p> : null}
    </div>
  );
}
