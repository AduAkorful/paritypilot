"use client";

import { allOf, countWord } from "@/lib/outcomes";
import { useEffect, useState, useSyncExternalStore } from "react";
import type { TrackedBasketInspection } from "@paritypilot/domain";
import { outcomeClass } from "@/components/parity-bar";
import { useActionScope } from "@/lib/action-scope";
import { backendUrl } from "@/lib/backend";
import { useLiveWallet } from "@/lib/live-session";
import { useLoad } from "@/lib/load";
import { shares, signedUsdMicro, sol, surplusTone, usdMicro } from "@/lib/money";
import { useClockMs, useQuoteClock } from "@/lib/quote-clock";
import { nextSaleStep, saleFloor, saleMandateStore, saleStopMessage } from "@/wallet/sale-mandate";
import { reconcileTrackedBasket, stopTrackedBasket } from "@/wallet/basket-client";
import { authorizeReduction, prepareReduction } from "@/wallet/manual-trade";
import { readMarketAvailability } from "@/wallet/market-availability";

type Leg = number;
/** After a sale is sent, the run waits for a newer read of the basket, up to this long, before deciding its next step. */
const SENT_SETTLE_MS = 15_000;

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
  // When a sale was last sent. The basket read on screen predates it until the reload lands.
  const [sent, setSent] = useState<{ atMs: number; seen: number } | null>(null);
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
  const sellable = partial || inspection.status === "complete";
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
        // Leaving by a free swap and a pair redemption returns more than a sale, which pays PREDICT's 2% fee.
        // When that way out cannot be prepared, the ordinary sale is offered instead.
        const prepared = await prepareReduction(authorization.basket, inspection.id, inspection.version, leg, "redeem")
          .catch(() => prepareReduction(authorization.basket, inspection.id, inspection.version, leg, "sale"));
        if (prepared.preview.marketAddress !== inspection.basket.legs[leg].address ||
            prepared.preview.groupAddress !== inspection.groupAddress) throw new Error("The market for this sale changed. Nothing was sent.");
        if (!signal.aborted) setReduction(prepared);
      } else if (reduction && !expired && reduction.preview.version === inspection.version) {
        await authorizeReduction(authorization.basket, reduction, authorization.signTransaction);
        saleMandateStore.secured(reduction.preview.minimumOutputMicro);
        setSent({ atMs: Date.now(), seen: inspection.position.observedAtUnix });
        setReduction(null);
        onChange();
      }
    } catch (cause) {
      if (!signal.aborted) setError(cause instanceof Error ? cause.message : "The sale could not be completed.");
      // A run that sells everything never carries on past a step that did not go through.
      saleMandateStore.stop("error");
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

  // Selling everything under one approval: the same prepare and approve steps, taken one outcome at a time.
  const mandates = useSyncExternalStore(saleMandateStore.subscribe, saleMandateStore.snapshot, saleMandateStore.serverSnapshot);
  const publicKey = wallet.session?.publicKey;
  const mandate = mandates.mandate?.basketId === inspection.id && mandates.mandate.wallet === publicKey && publicKey === inspection.wallet ? mandates.mandate : null;
  const clockMs = useClockMs();
  const sale = inspection.sale ?? null;
  const saleExpired = useQuoteClock(sale?.validUntilUnix ?? null);
  // A sale price is good for a few seconds. Reading the basket again brings a fresh one.
  useEffect(() => {
    if (!saleExpired || busy) return;
    onChange();
    const timer = setInterval(onChange, 5_000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saleExpired, busy]);
  const quotedMinimums = sale && !saleExpired ? Object.fromEntries(sale.legs.map(leg => [leg.leg, leg.minimumMicro])) : null;
  // Holdings read while a transaction is unconfirmed are not shown, so "nothing left" is only trusted once it settles.
  const held = inspection.position.holdings.flatMap((holding, index) => {
    const quantity = inspection.strategy === "yes" ? holding.yesTokens : holding.noTokens;
    return inspection.basket.legs[index]?.status === "reconciled" && quantity && BigInt(quantity.amount) > 0n ? [index] : [];
  });
  const step = mandate ? nextSaleStep(mandate, {
    nowMs: clockMs, busy: busy || (sent !== null && clockMs - sent.atMs < SENT_SETTLE_MS && (clockMs - sent.atMs < 2_000 || sent.seen === inspection.position.observedAtUnix)), error: error !== null, interrupted, remaining: held, quotedMinimums,
    availabilityLoading: availability.phase === "loading" || availability.phase === "idle" || (held.length > 0 && sellableLegs.length === 0 && policy?.reduce.enabled !== false),
    prepared: reduction ? { leg: reduction.preview.legIndex, minimumMicro: reduction.preview.minimumOutputMicro, expired: expired || reduction.preview.version !== inspection.version } : null,
  }) : null;
  const stepKey = step ? `${step.do}:${"leg" in step ? step.leg : ""}:${"reason" in step ? step.reason : ""}:${inspection.version}` : null;
  useEffect(() => {
    if (!step) return;
    if (step.do === "done") { saleMandateStore.finish(); return; }
    if (step.do === "stop") { saleMandateStore.stop(step.reason); return; }
    if (step.do === "wait") return;
    // A sent sale needs a moment to confirm before its status is worth reading.
    const timer = setTimeout(() => {
      if (step.do === "check_status") { saleMandateStore.checked(); void run("reconcile"); }
      else if (step.do === "prepare") { saleMandateStore.prepared(); void reduce(step.leg as Leg); }
      else void reduce();
    }, step.do === "check_status" ? 1_500 : 0);
    return () => clearTimeout(timer);
    // The step is fully described by its key; the handlers it calls read current state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stepKey]);
  const saleRun = {
    active: mandate !== null,
    floorMicro: mandate?.floorMicro ?? null,
    stopped: mandates.stopped?.basketId === inspection.id ? saleStopMessage[mandates.stopped.reason] : null,
    start: () => { if (publicKey && sale && !saleExpired) { setError(null); saleMandateStore.grant(inspection.id, publicKey, saleFloor(sale.minimumMicro)); } },
    cancel: () => saleMandateStore.cancel(),
  };

  return {
    sale, saleExpired, saleRun, held,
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
  const feeFree = reduction?.preview.route === "redeem";
  const saved = feeFree && reduction?.preview.saleOutputMicro ? BigInt(reduction.preview.minimumOutputMicro) - BigInt(reduction.preview.saleOutputMicro) : null;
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
          {feeFree ? <p className="bx-note">Leave {side} {labels[reduction.preview.legIndex] ?? "holding"} without the sale fee: part is swapped to the other side, which is free on PREDICT, and the pairs are redeemed at $1.00 each, in one transaction.{saved !== null && saved > 0n ? <> That is <b className="num">{usdMicro(saved)}</b> more than selling, which pays a 2% fee.</> : null}</p>
            : <p className="bx-note">Sell {side} {labels[reduction.preview.legIndex] ?? "holding"} back at today&rsquo;s price.</p>}
          <dl className="bx-terms">
            <div><dt>You sell</dt><dd className="num">{shares(reduction.preview.quantityMicro) ?? "—"} {side} shares</dd></div>
            <div><dt>{feeFree ? "You get" : "You get at least"}</dt><dd className="num">{usdMicro(reduction.preview.minimumOutputMicro)}</dd></div>
            {feeFree && reduction.preview.saleOutputMicro ? <div><dt>A sale would pay about</dt><dd className="num">{usdMicro(reduction.preview.saleOutputMicro)}</dd></div> : null}
            <div><dt>Result at that amount</dt><dd className={`num ${tone === "text-surplus" ? "profit" : tone === "text-short" ? "loss" : ""}`}>{signedUsdMicro(result) ?? "Cost unknown"}</dd></div>
            <div><dt>Network fee</dt><dd className="num">{sol(reduction.preview.networkFeeLamports)} SOL</dd></div>
          </dl>
          {expired ? <p className="bx-note" role="status">This sale quote expired. Nothing was sent. Get a fresh one.</p> : (
            <button type="button" className="btn btn-buy" disabled={disabled} onClick={() => void recovery.approveSale()}>
              {recovery.busy ? "Waiting for wallet…" : feeFree ? `Approve · get ${usdMicro(reduction.preview.minimumOutputMicro) ?? "—"}` : `Approve sale · get at least ${usdMicro(reduction.preview.minimumOutputMicro) ?? "—"}`}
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

/** Progress of a one-approval sale, or why it stopped. Shown wherever the basket page is in its flow. */
export function SaleRunNotice({ recovery }: { recovery: BasketRecoveryState }) {
  const { saleRun } = recovery;
  if (saleRun.active) {
    const sold = recovery.sales.length;
    return (
      <div className="bx-run" role="status">
        <b>Selling{recovery.held.length ? ` · ${recovery.held.length} left` : ""}</b>
        <span>{recovery.interrupted ? "Waiting for a sale to confirm…" : recovery.reduction ? "Sending the next sale…" : "Pricing the next sale…"}{sold ? ` ${sold} sold so far.` : ""} Keep this tab open.</span>
        <button type="button" className="bx-quiet" onClick={saleRun.cancel}>Stop after this step</button>
      </div>
    );
  }
  return saleRun.stopped ? <p className="bx-warn bx-gap" role="status">{saleRun.stopped}</p> : null;
}

/**
 * Selling a complete basket before the market settles, beside what holding it pays. Selling back through the
 * same pools usually returns less than holding, and the figures say so plainly.
 */
export function SellNowPanel({ recovery, inspection, labels, locked, closes }: {
  recovery: BasketRecoveryState; inspection: TrackedBasketInspection; labels: string[]; locked: boolean; closes: string | null;
}) {
  const { sale, saleExpired, saleRun } = recovery;
  const blocked = sellBlockedReason(recovery);
  if (saleRun.active) return null;
  if (!sale) return <p className="bx-note bx-gap">{blocked ?? "There is no price to sell this at right now. That happens when the market has no current prices, or when an older basket of yours on this market holds the same outcomes: shares are sold oldest first, so that one has to be sold before this one."}</p>;
  const floor = saleFloor(sale.minimumMicro);
  const hold = sale.holdMinimumMicro;
  // Display only: exact micro-unit amounts from the quote and the records.
  const against = hold !== null ? (BigInt(floor) - BigInt(hold)).toString() : null;
  const result = sale.costMicro !== null ? (BigInt(floor) - BigInt(sale.costMicro)).toString() : null;
  const tone = (value: string | null) => { const name = surplusTone(value); return name === "text-surplus" ? "profit" : name === "text-short" ? "loss" : ""; };
  const count = sale.legs.length;
  return (
    <div className="bx-step" aria-live="polite">
      <dl className="bx-terms">
        <div><dt>Sell now, at least</dt><dd className="num">{usdMicro(floor)}</dd></div>
        <div><dt>Hold, at least{closes ? <small> · settles no earlier than {closes}</small> : null}</dt><dd className="num">{usdMicro(hold) ?? "Unavailable"}</dd></div>
        <div><dt>Selling now instead of holding</dt><dd className={`num ${tone(against)}`}>{signedUsdMicro(against) ?? "—"}</dd></div>
        <div><dt>Result if you sell, against what you paid</dt><dd className={`num ${tone(result)}`}>{signedUsdMicro(result) ?? "Cost unknown"}</dd></div>
      </dl>
      {against !== null && BigInt(against) < 0n ? <p className="bx-warn">Selling now returns less than holding to settlement. Selling goes back through the same pools you bought from, and pays their fees again.</p> : null}
      <p className="bx-note">One approval, {count === 1 ? "one sale" : `${countWord(count)} sales`}, each priced again before it is sent. Expected about {usdMicro(sale.expectedMicro)}. If prices move so the total would come in under {usdMicro(floor)}, the run stops and you keep what is unsold.</p>
      <button type="button" className="btn btn-buy" disabled={locked || recovery.busy || saleExpired || blocked !== null} onClick={saleRun.start}>
        {saleExpired ? "Updating the price…" : `Sell ${allOf(count)} · get at least ${usdMicro(floor)}`}
      </button>
      {blocked ? <p className="bx-note">{blocked}</p> : null}
      <details>
        <summary>Sell one outcome only</summary>
        {inspection.targetLeg == null ? <p className="bx-warn bx-gap">After one outcome is sold this is no longer a full basket: the minimum payout no longer holds, and the result depends on which outcome wins.</p> : null}
        <SellBackPanel recovery={recovery} inspection={inspection} labels={labels} locked={locked} />
      </details>
    </div>
  );
}
