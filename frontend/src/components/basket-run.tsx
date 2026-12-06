"use client";

import { allBuysAre, allOf, countWord } from "@/lib/outcomes";
import Link from "next/link";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { SETTLEMENT_MAX_AGE_SECONDS, type ScannerMarket, type TrackedBasketInspection } from "@paritypilot/domain";
import { outcomeClass } from "@/components/parity-bar";
import { WalletDialogButton } from "@/components/wallet-dialog";
import { useActionScope } from "@/lib/action-scope";
import { backendUrl } from "@/lib/backend";
import { useLiveWallet } from "@/lib/live-session";
import { useLoad } from "@/lib/load";
import { shares, sol, usdMicro } from "@/lib/money";
import { usePurpose } from "@/lib/purpose";
import { useClockMs, useQuoteClock } from "@/lib/quote-clock";
import { formatUtcDateTime } from "@/lib/time";
import { walletActionMessage } from "@/lib/wallet-errors";
import { readScannerMarket } from "@/scanner/client";
import { WalletRequestError } from "@/wallet/basket-auth";
import { inspectTrackedBasket, reconcileTrackedBasket } from "@/wallet/basket-client";
import { batchStopMessage, batchStore, guestBatchTesting, nextBatchStep } from "@/wallet/basket-batch";
import { mandateStopMessage, mandateStore, nextMandateStep } from "@/wallet/basket-mandate";
import { authorizeAtomicBasket, authorizeDevnetBatch, authorizeDevnetLeg, BATCH_MAX_BUYS, prepareAtomicBasket, prepareDevnetBatch, prepareDevnetLeg, submitSignedBuy, type PreparedBatch, type SignedBuy } from "@/wallet/manual-trade";
import { atomicWalletKey, readMarketAvailability } from "@/wallet/market-availability";
import { marketHasSettled } from "@/wallet/progress-presentation";

/** How long a one-approval run waits for the basket to reload after sending a buy. */
const SENT_REFRESH_MS = 10_000;

/**
 * Runs the buys of one recorded basket: shows its legs, prepares each transaction, asks the wallet to approve,
 * checks transaction status, and offers the one-transaction path when it is enabled for this wallet.
 * It is the only place that prepares or signs basket buys, so the market page's ticket and the basket page
 * share one implementation.
 */
export type BasketRunProps = {
  /** Tracked basket id, as returned when the basket was recorded. */
  id: string;
  /**
   * "ticket": compact, inside the market page's buy ticket. Legs tick off in place; no receipts or page chrome.
   * "page": inside the basket page, where receipts and recovery sit around it.
   */
  variant: "ticket" | "page";
  /** The market, when the caller already has it loaded. The component reads it itself when omitted. */
  market?: ScannerMarket | null;
  /** Called once when every leg is bought and confirmed. */
  onComplete?: () => void;
};

type Leg = number;

/** The market's outcome names, or numbered placeholders while the market is unknown. */
export const basketLabels = (market: ScannerMarket | null | undefined, count: number) =>
  market?.outcomeLabels.length === count ? market.outcomeLabels : Array.from({ length: count }, (_, index) => `Outcome ${index + 1}`);
export const sideWord = (strategy: "yes" | "no" | undefined) => (strategy ?? "no").toUpperCase();

/**
 * Reads one recorded basket for the connected wallet. A guest wallet's pending basket is reconciled on open,
 * because a guest has no wallet popup to come back from and would otherwise look stuck.
 */
// A run tries a refused preparation this many more times, this far apart, before it stops and asks.
const PREPARE_RETRIES = 2;
const PREPARE_RETRY_MS = 2_000;

export function useTrackedBasket(id: string | null, refresh: number) {
  const { wallet } = useLiveWallet();
  return usePurpose("baskets", id, async session => {
    const inspection = await inspectTrackedBasket(session, id ?? "");
    if (wallet.session?.kind === "guest" && inspection.status === "pending" && session.isCurrent() && !session.signal.aborted) {
      return reconcileTrackedBasket(session, inspection.id).catch(() => inspection);
    }
    return inspection;
  }, refresh, { keepDataOnError: true });
}

/**
 * The buy engine for one basket. Callers must remount it (React `key`) whenever the basket's version changes,
 * so prepared terms never outlive the state they were prepared against.
 */
export function useBasketRun({ inspection, market, onChange }: {
  inspection: TrackedBasketInspection; market: ScannerMarket | null; onChange: () => void;
}) {
  const { wallet, matches } = useLiveWallet();
  const configured = backendUrl();
  const beginAction = useActionScope();
  const lifecycle = market?.lifecycle;
  const capability = useLoad(configured.ok ? configured.origin : null, async signal => {
    if (!configured.ok) return { buy: false, atomic: false, atomicExit: false, reason: null, buyReason: null as string | null, atomicWallets: [] as string[] };
    if (process.env.NEXT_PUBLIC_HOSTED_DEVNET_EXECUTION === "1") {
      const result = await readMarketAvailability(configured.origin, inspection.groupAddress, signal);
      return { buy: result.buy.enabled, atomic: result.atomicBuy?.enabled === true, atomicExit: result.atomicExit?.enabled === true, reason: result.atomicBuy?.reason ?? null, buyReason: result.buy.reason ?? null, atomicWallets: Array.isArray(result.atomicWallets) ? result.atomicWallets : [] };
    }
    const response = await fetch(`${configured.origin}/capabilities`, { signal, cache: "no-store" });
    if (!response.ok) return { buy: false, atomic: false, atomicExit: false, reason: null, buyReason: null as string | null, atomicWallets: [] as string[] };
    const data: { manualTrade?: unknown } = await response.json();
    return { buy: data.manualTrade === true, atomic: false, atomicExit: false, reason: null, buyReason: null as string | null, atomicWallets: [] as string[] };
  });
  const settled = marketHasSettled(lifecycle);
  const verifiedYesCancellation = inspection.strategy === "yes" && lifecycle === "cancelled" &&
    market?.review.resolutionModel === "exactly_one_yes_all_no_on_cancellation" &&
    market.legsFinalized?.length === inspection.basket.legs.length && market.legsFinalized.every(Boolean) &&
    market.legsWinningSides?.length === inspection.basket.legs.length && market.legsWinningSides.every(side => side === "no");
  const canPrepare = capability.phase === "ready" && capability.data.buy && !inspection.basket.stopped && !inspection.position.unresolved && !settled;
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // A ref closes the gap between a click and React re-rendering `busy`, so a wallet is never prompted twice.
  const busyRef = useRef(false);
  // Refusals in a row while a one-approval run prepares its next buy.
  const refusedRef = useRef(0);
  const [atomic, setAtomic] = useState<Awaited<ReturnType<typeof prepareAtomicBasket>> | null>(null);
  const atomicExpired = useQuoteClock(atomic ? atomic.preview.approveByMs / 1000 : null);
  // One-transaction baskets are measured per wallet type; a pass for one wallet does not enable another.
  const walletKey = atomicWalletKey(wallet.session);
  const atomicMeasured = capability.phase === "ready" && !!walletKey && capability.data.atomicWallets.includes(walletKey);
  const canPrepareAtomic = canPrepare && capability.phase === "ready" && capability.data.atomic && atomicMeasured &&
    !!market && market.groupAddress === inspection.groupAddress && inspection.basket.legs.every(leg => leg.status === "ready");
  const [prepared, setPrepared] = useState<Awaited<ReturnType<typeof prepareDevnetLeg>> | null>(null);
  const [lossOffer, setLossOffer] = useState<{ leg: Leg; lockedLossMicro: string; worstIfStoppedMicro: string } | null>(null);
  const [lossAccepted, setLossAccepted] = useState(false);
  const quoteExpired = useQuoteClock(prepared ? prepared.preview.expiresAtMs / 1000 : null);
  // Several buys prepared for one wallet approval. Once signed they wait in `batchStore`, which outlives this engine.
  const [preparedBatch, setPreparedBatch] = useState<PreparedBatch | null>(null);
  const batchExpired = useQuoteClock(preparedBatch ? preparedBatch.legs[0]!.preview.expiresAtMs / 1000 : null);
  // After a buy is sent this view is out of date until the basket reloads; the reload remounts the engine.
  const [sentAt, setSentAt] = useState<number | null>(null);
  const positionExpired = useQuoteClock(inspection.position.observedAtUnix + SETTLEMENT_MAX_AGE_SECONDS);
  const legs = inspection.basket.legs;
  // A position backing one outcome uses only some of the legs; the others are marked skipped.
  const current = legs.findIndex(leg => leg.status !== "reconciled" && leg.status !== "skipped");
  const finished = current === -1;
  const canPrepareExit = finished && inspection.targetLeg == null && !inspection.basket.stopped && !settled && !inspection.position.unresolved &&
    capability.phase === "ready" && capability.data.atomicExit && atomicMeasured && market?.groupAddress === inspection.groupAddress;
  const active = (finished ? Math.max(0, legs.findLastIndex(leg => leg.status !== "skipped")) : current) as Leg;
  const tradingUnavailableReason = capability.phase === "loading" || capability.phase === "idle" ? "Checking whether buying is available…"
    : capability.phase === "error" ? "Buying availability could not be checked. Refresh the page to try again."
    : inspection.basket.stopped ? "This basket is stopped, so no more buys can be made. You can still sell back what you hold."
    : inspection.position.unresolved ? "A transaction is still being confirmed. Check its status before the next buy."
    : capability.data.buyReason ?? "Buying is turned off for this market right now. You can still check transaction status and sell back what you hold.";
  const needsRecovery = inspection.status === "partial" || legs.some(leg => leg.status === "unknown" || leg.status === "failed");
  const needsStatusCheck = inspection.position.unresolved || (!finished && ["submitted", "unknown", "confirmed"].includes(legs[active]?.status ?? ""));

  const executeAtomic = async (selling = false) => {
    if (!(selling ? canPrepareExit : canPrepareAtomic) || !configured.ok || !wallet.session || !market || busy || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const authorization = await wallet.executionAuthorization(wallet.session, configured.origin, beginAction());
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
      setError(walletActionMessage(cause, "Check the basket before retrying."));
    } finally { busyRef.current = false; setBusy(false); }
  };

  const prepare = async (leg: Leg, acceptLockedLoss = false) => {
    if (!canPrepare || !configured.ok || !wallet.session || busy || busyRef.current) return;
    if (acceptLockedLoss && (!lossAccepted || lossOffer?.leg !== leg)) return;
    busyRef.current = true;
    setAtomic(null);
    setBusy(true);
    setError(null);
    const signal = beginAction();
    try {
      const authorization = await wallet.executionAuthorization(wallet.session, configured.origin, signal);
      const next = await prepareDevnetLeg(authorization.basket, inspection.id, inspection.version, leg, inspection.strategy, acceptLockedLoss);
      if (!market || market.groupAddress !== inspection.groupAddress || next.preview.groupAddress !== market.groupAddress ||
          next.preview.marketAddress !== inspection.basket.legs[leg].address || next.preview.creatorAuthority !== market.review.authority) {
        throw new Error("Prepared leg does not match the reviewed market.");
      }
      setPrepared(next);
      setLossOffer(null);
      setLossAccepted(false);
      refusedRef.current = 0;
    } catch (cause) {
      const detail = cause instanceof WalletRequestError && cause.status === 409 ? cause.detail : undefined;
      // The server refuses a losing completion until the holder sees both outcomes and opts in.
      if (offerLoss(cause, leg)) {
        // Shown below with its own acknowledgement.
      } else if (cause instanceof WalletRequestError && cause.status === 409 && !detail?.code && !signal.aborted &&
          mandateStore.snapshot().mandate?.basketId === inspection.id && refusedRef.current < PREPARE_RETRIES) {
        // During a run the server can refuse a buy only because the one before it is still being recorded, or
        // because its read of the chain did not line up. Nothing was sent, so read the basket again and let the
        // run prepare once more instead of stopping; a refusal that repeats still stops it.
        refusedRef.current++;
        await new Promise(resolve => setTimeout(resolve, PREPARE_RETRY_MS));
        onChange();
      } else {
        refusedRef.current = 0;
        setLossOffer(null);
        setError(walletActionMessage(cause, "The buy was not prepared."));
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const offerLoss = (cause: unknown, leg: Leg) => {
    const detail = cause instanceof WalletRequestError && cause.status === 409 ? cause.detail : undefined;
    if (detail?.code !== "completion_at_loss" || !detail.lockedLossMicro || !detail.worstIfStoppedMicro) return false;
    setLossOffer({ leg, lockedLossMicro: detail.lockedLossMicro, worstIfStoppedMicro: detail.worstIfStoppedMicro });
    setLossAccepted(false);
    return true;
  };

  const prepareBatch = async (count: number) => {
    if (!canPrepare || !configured.ok || !wallet.session || busy || busyRef.current || count < 2) return;
    busyRef.current = true;
    setAtomic(null);
    setPrepared(null);
    setBusy(true);
    setError(null);
    batchStore.clearStopped();
    const signal = beginAction();
    try {
      const authorization = await wallet.executionAuthorization(wallet.session, configured.origin, signal);
      const next = await prepareDevnetBatch(authorization.basket, inspection.id, inspection.version, active, count, inspection.strategy);
      if (!market || market.groupAddress !== inspection.groupAddress || next.legs.some(({ preview }) => preview.groupAddress !== market.groupAddress ||
          preview.marketAddress !== inspection.basket.legs[preview.legIndex]?.address || preview.creatorAuthority !== market.review.authority ||
          inspection.basket.legs[preview.legIndex]?.status !== "ready")) {
        throw new Error("Prepared buys do not match the reviewed market.");
      }
      setPreparedBatch(next);
      setLossOffer(null);
      setLossAccepted(false);
    } catch (cause) {
      // A losing completion is decided one buy at a time, with its own acknowledgement.
      if (!offerLoss(cause, active)) {
        setLossOffer(null);
        setError(walletActionMessage(cause, "The buys were not prepared."));
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const signBatch = async () => {
    const first = preparedBatch?.legs[0]?.preview;
    if (!preparedBatch || !first?.batch || batchExpired || Date.now() >= first.expiresAtMs || !canPrepare || !configured.ok || !wallet.session || busy || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    const signal = beginAction();
    try {
      const authorization = await wallet.executionAuthorization(wallet.session, configured.origin, signal);
      if (!authorization.canSignBatch()) throw new Error("This wallet cannot sign several buys in one approval. Approve each buy separately.");
      const buys = await authorizeDevnetBatch(authorization.basket, preparedBatch, authorization.isCurrent, authorization.signTransactions);
      // Nothing is sent here. The run below sends the first buy now and each later one after the buy before it confirms.
      batchStore.hold({ basketId: inspection.id, wallet: inspection.wallet, size: buys.length, sendByMs: first.batch.sendByMs, buys });
      setPreparedBatch(null);
    } catch (cause) {
      setPreparedBatch(null);
      setError(walletActionMessage(cause, "Nothing was sent. Approve each buy separately if this wallet cannot sign several at once."));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const sendSigned = async (buy: SignedBuy) => {
    if (!canPrepare || !configured.ok || !wallet.session || busy || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    const signal = beginAction();
    try {
      const authorization = await wallet.executionAuthorization(wallet.session, configured.origin, signal);
      // Taken off the list before it goes out, so a signed buy is never offered to the server twice from here.
      batchStore.sent(buy.attemptId);
      await submitSignedBuy(authorization.basket, inspection.id, buy, authorization.isCurrent);
      setSentAt(Date.now());
      onChange();
    } catch (cause) {
      batchStore.stop("error");
      onChange();
      setError(walletActionMessage(cause, "Check the transaction status before trying again."));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const sign = async () => {
    if (!prepared || quoteExpired || Date.now() >= prepared.preview.expiresAtMs || !canPrepare || !configured.ok || !wallet.session || busy || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    const signal = beginAction();
    try {
      const authorization = await wallet.executionAuthorization(wallet.session, configured.origin, signal);
      await authorizeDevnetLeg(authorization.basket, prepared, authorization.isCurrent, authorization.signTransaction);
      setPrepared(null);
      setSentAt(Date.now());
      onChange();
    } catch (cause) {
      setPrepared(null);
      onChange();
      setError(walletActionMessage(cause, "Check the transaction status before trying again."));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const reconcile = async () => {
    if (!configured.ok || !wallet.session || busy || busyRef.current) return;
    busyRef.current = true;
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
      setError(walletActionMessage(cause, "The transaction status could not be checked."));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  // One approval, one transaction per buy. Only a wallet that signs inside the page can do this without a prompt per buy.
  const clockMs = useClockMs();
  const mandates = useSyncExternalStore(mandateStore.subscribe, mandateStore.snapshot, mandateStore.serverSnapshot);
  const publicKey = wallet.session?.publicKey;
  const oneApprovalAvailable = wallet.session?.kind === "guest" && publicKey === inspection.wallet;
  const mandate = oneApprovalAvailable && mandates.mandate?.basketId === inspection.id && mandates.mandate.wallet === publicKey ? mandates.mandate : null;
  const spentMicro = inspection.receipts?.acquisitionMicro ??
    String(inspection.position.holdings.reduce((sum, holding) => sum + BigInt(holding?.remainingCost?.amount ?? 0), 0n));
  const step = mandate ? nextMandateStep(mandate, {
    nowMs: clockMs, finished, busy: busy || (sentAt !== null && clockMs - sentAt < SENT_REFRESH_MS), error: error !== null, lossOffered: lossOffer !== null,
    legNeedsDecision: !finished && (legs[active]?.status === "failed" || legs[active]?.status === "unknown"),
    needsStatusCheck, canPrepare, availabilityLoading: capability.phase === "loading" || capability.phase === "idle",
    prepared: prepared ? { inputMicro: prepared.preview.inputMicro, expired: quoteExpired || (clockMs > 0 && clockMs >= prepared.preview.expiresAtMs) } : null,
    spentMicro,
  }) : null;
  const stepKey = step ? step.do === "stop" ? `stop:${step.reason}` : step.do : null;
  useEffect(() => {
    if (!step) return;
    if (step.do === "done") { mandateStore.finish(); return; }
    if (step.do === "stop") { mandateStore.stop(step.reason); return; }
    if (step.do === "wait") return;
    // A sent buy needs a moment to confirm before its status is worth reading.
    const timer = setTimeout(() => {
      if (step.do === "check_status") { mandateStore.count("statusChecks"); void reconcile(); }
      else if (step.do === "prepare") { mandateStore.count("preparations"); setPrepared(null); void prepare(active); }
      else void sign();
    }, step.do === "check_status" ? 1_500 : 0);
    return () => clearTimeout(timer);
    // The step is recomputed every render; it only needs to act when the step, the basket or the busy state changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stepKey, busy, inspection.version, prepared?.attemptId]);
  // One wallet prompt for several buys: a browser wallet that can sign a batch, or the guest wallet under its test switch.
  useEffect(() => { batchStore.restore(); }, []);
  const batches = useSyncExternalStore(batchStore.subscribe, batchStore.snapshot, batchStore.serverSnapshot);
  const signedBatch = batches.batch?.basketId === inspection.id && batches.batch.wallet === publicKey && publicKey === inspection.wallet ? batches.batch : null;
  const legsLeft = legs.filter((leg, index) => index >= active && leg.status !== "skipped" && leg.status !== "reconciled");
  const batchCount = finished || legsLeft.some(leg => leg.status !== "ready") ? 0 : Math.min(BATCH_MAX_BUYS, legsLeft.length);
  const batchOffered = batchCount >= 2 && publicKey === inspection.wallet && mandate === null && signedBatch === null &&
    (wallet.session?.kind === "guest" ? guestBatchTesting() : wallet.signsBatches());
  const batchStep = signedBatch && !mandate ? nextBatchStep(signedBatch, {
    nowMs: clockMs, finished, busy: busy || (sentAt !== null && clockMs - sentAt < SENT_REFRESH_MS), error: error !== null,
    activeLeg: active, activeReady: legs[active]?.status === "ready",
    legNeedsDecision: !finished && (legs[active]?.status === "failed" || legs[active]?.status === "unknown"),
    needsStatusCheck, canPrepare, availabilityLoading: capability.phase === "loading" || capability.phase === "idle",
  }) : null;
  const batchKey = batchStep ? batchStep.do === "stop" ? `stop:${batchStep.reason}` : batchStep.do === "send" ? `send:${batchStep.buy.attemptId}` : batchStep.do : null;
  useEffect(() => {
    if (!batchStep) return;
    if (batchStep.do === "done") { batchStore.finish(); return; }
    if (batchStep.do === "stop") { batchStore.stop(batchStep.reason); return; }
    if (batchStep.do === "wait") return;
    // A sent buy needs a moment to confirm before its status is worth reading.
    const timer = setTimeout(() => {
      if (batchStep.do === "check_status") { batchStore.countStatusCheck(); void reconcile(); }
      else if (batchStep.do === "send") void sendSigned(batchStep.buy);
    }, batchStep.do === "check_status" ? 1_500 : 0);
    return () => clearTimeout(timer);
    // As with the one-approval run above, the step only needs to act when it, the basket or the busy state changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batchKey, busy, inspection.version]);
  const batch = {
    offered: batchOffered, count: batchCount, left: legsLeft.length,
    prepared: preparedBatch, expired: batchExpired,
    running: signedBatch !== null, size: signedBatch?.size ?? 0, waiting: signedBatch?.buys.length ?? 0,
    confirming: sentAt !== null || needsStatusCheck,
    stopped: batches.stopped?.basketId === inspection.id ? batchStopMessage[batches.stopped.reason] : null,
    prepare: () => prepareBatch(batchCount), sign: signBatch,
    discard: () => setPreparedBatch(null),
    stop: () => batchStore.stop("cancelled"),
  };
  const oneApproval = {
    available: oneApprovalAvailable, running: mandate !== null,
    confirming: sentAt !== null || needsStatusCheck,
    stopped: mandates.stopped?.basketId === inspection.id ? mandateStopMessage[mandates.stopped.reason] : null,
    start: () => { if (oneApprovalAvailable && publicKey) mandateStore.grant(inspection.id, publicKey, inspection.budgetMicro); },
    stop: () => mandateStore.cancel(),
  };

  return {
    oneApproval, batch,
    capability, settled, lifecycle, verifiedYesCancellation, canPrepare, canPrepareAtomic, canPrepareExit, tradingUnavailableReason,
    needsRecovery, needsStatusCheck, legs, active, finished, busy, error, prepared, quoteExpired, positionExpired,
    atomic, atomicExpired, lossOffer, lossAccepted, setLossAccepted,
    prepare, sign, reconcile, executeAtomic,
    discardPrepared: () => setPrepared(null),
    discardAtomic: () => setAtomic(null),
  };
}

export type BasketRunState = ReturnType<typeof useBasketRun>;

/** What each leg is doing, in plain words. */
export function legStatusWords(status: string, isNext: boolean): string {
  switch (status) {
    case "reconciled": return "Confirmed onchain";
    case "submitted":
    case "confirmed": return "Sent. Waiting for confirmation";
    case "unknown": return "Status unknown. Check the transaction";
    case "failed": return "Did not go through";
    case "awaiting_signature": return isNext ? "Terms prepared, not approved yet" : "Waiting";
    default: return isNext ? "Next to buy" : "Waiting";
  }
}

function Terms({ rows }: { rows: Array<[string, string | null]> }) {
  return (
    <dl className="bx-terms">
      {rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd className="num">{value ?? "Unavailable"}</dd></div>)}
    </dl>
  );
}

/** The one-transaction sale of a complete basket. Shown only when it is measured for this wallet type. */
export function BasketExitPanel({ run, inspection, labels }: { run: BasketRunState; inspection: TrackedBasketInspection; labels: string[] }) {
  if (!run.canPrepareExit) return null;
  const ready = run.atomic?.selling && !run.atomicExpired ? run.atomic : null;
  return (
    <div className="bx-step" aria-live="polite">
      <p className="bx-note">Sell everything this basket holds in one transaction. Selling gives up the minimum payout.</p>
      {ready ? <Terms rows={[
        ["You get at least", usdMicro(ready.preview.protectedPayoutMicro)],
        ...ready.preview.legs.map((leg, index): [string, string | null] => [`Sell ${shares(leg.inputMicro) ?? "—"} ${ready.preview.strategy.toUpperCase()} ${labels[index]}`, `at least ${usdMicro(leg.minimumOutputMicro) ?? "—"}`]),
        ["Network fee", `${sol(ready.preview.networkFeeLamports) ?? "—"} SOL`],
      ]} /> : null}
      <button type="button" className="btn btn-ghost btn-sm bx-wide" disabled={run.busy} onClick={() => void run.executeAtomic(true)}>
        {run.busy ? "Working…" : ready ? `Approve sale · get at least ${usdMicro(ready.preview.protectedPayoutMicro) ?? "—"}` : `Get a sale quote for this ${sideWord(inspection.strategy)} basket`}
      </button>
      {ready ? <button type="button" className="bx-quiet" disabled={run.busy} onClick={run.discardAtomic}>Discard this quote</button> : null}
    </div>
  );
}

/**
 * The engine's interface: the current transaction's terms, then one primary button that says what happens next.
 * `showLegs` adds the legs ticking off, for places that do not already list them.
 */
export function BasketRunPanel({ run, inspection, labels, variant, showLegs = variant === "ticket", onSellInstead }: {
  run: BasketRunState; inspection: TrackedBasketInspection; labels: string[]; variant: "ticket" | "page"; showLegs?: boolean;
  /** On the basket page, switches to the sell-back option in place instead of following a link. */
  onSellInstead?: () => void;
}) {
  const side = sideWord(inspection.strategy);
  const { legs, active, finished, prepared, lossOffer, busy } = run;
  const bought = legs.filter(leg => leg.status === "reconciled").length;
  const used = legs.flatMap((leg, index) => leg.status === "skipped" ? [] : [index]);
  const total = used.length;
  const count = countWord(total);
  const backing = inspection.targetLeg ?? null;
  const step = `${Math.max(0, used.indexOf(active)) + 1} of ${total}`;
  const cost = (index: number) => {
    if (prepared && prepared.preview.legIndex === index) return usdMicro(prepared.preview.inputMicro);
    if (legs[index]?.status !== "reconciled" || run.positionExpired) return null;
    return usdMicro(inspection.position.holdings[index]?.remainingCost?.amount);
  };
  const offering = !!lossOffer && !prepared && run.canPrepare && lossOffer.leg === active;
  const canStart = run.canPrepare && !finished && !prepared && !offering && (legs[active]?.status === "ready" || legs[active]?.status === "awaiting_signature");
  const atomicReady = run.atomic && !run.atomic.selling && !run.atomicExpired ? run.atomic : null;
  const batch = run.batch;
  const batchTerms = batch.prepared && !prepared ? batch.prepared.legs.map(item => item.preview) : null;
  const sumOf = (pick: (preview: NonNullable<typeof batchTerms>[number]) => string) => (batchTerms ?? []).reduce((sum, preview) => sum + BigInt(pick(preview)), 0n).toString();
  const batchWord = (n: number) => `${countWord(n)} buys`;
  const yesWarning = inspection.strategy === "yes" ? <p className="bx-warn">If this market is cancelled, {backing === null ? "a YES basket" : "this position"} pays $0.00.</p> : null;

  return (
    <div className={`bx-run bx-run-${variant}`}>
      {variant === "ticket" ? (
        <h3>{total === 1 ? "The buy" : `The ${count} buys`} <span className={`chip${finished ? " good" : ""}`}>{bought} of {total}</span></h3>
      ) : null}
      {/* Backing one outcome through the others is several buys; say why, so the list is not a surprise. */}
      {variant === "ticket" && backing !== null && total > 1 && inspection.strategy !== "yes" ? (
        <p className="bx-note bx-why">You back {labels[backing]} by buying NO on the {count} other outcomes. Together they pay the most if {labels[backing]} wins, and part of it back if another outcome wins.</p>
      ) : null}
      {showLegs ? (
        <div className="prog" role="list" aria-label={total === 1 ? "The buy" : `The ${count} buys`}>
          {legs.map((leg, index) => {
            if (leg.status === "skipped") return null;
            const isNext = index === active && !finished;
            const working = isNext && (leg.status === "submitted" || leg.status === "confirmed" || (busy && !!prepared));
            const state = leg.status === "reconciled" ? "done" : leg.status === "failed" || leg.status === "unknown" ? "fail" : working ? "doing" : isNext ? "bx-next" : "";
            return (
              <div key={leg.address} role="listitem" className={`prog-leg ${state} ${outcomeClass(index)}`} aria-current={isNext ? "step" : undefined}>
                <span className="st" aria-hidden="true">{leg.status === "reconciled" ? "✓" : leg.status === "failed" || leg.status === "unknown" ? "!" : ""}</span>
                <span>{side} {labels[index]}<small>{working && busy ? "Approve in your wallet…" : legStatusWords(leg.status, isNext)}</small></span>
                <span className="num">{cost(index) ?? ""}</span>
              </div>
            );
          })}
        </div>
      ) : null}

      <div className="bx-step" aria-live="polite">
        {run.settled && !finished ? <p className="bx-note">{run.lifecycle === "cancelled" ? "The market was cancelled." : "The market has resolved."} No more buys can be made for this basket.</p> : null}
        {!run.canPrepare && !run.settled && !finished ? <p className="bx-note">{run.tradingUnavailableReason}</p> : null}

        {run.canPrepareAtomic && !prepared ? (
          <div className="bx-atomic">
            <b>Buy all three in one approval</b>
            {atomicReady ? <>
              <Terms rows={[
                ["You pay", usdMicro(atomicReady.preview.spendMicro)],
                ["Minimum payout", usdMicro(atomicReady.preview.protectedPayoutMicro)],
                ...atomicReady.preview.legs.map((leg, index): [string, string | null] => [`${atomicReady.preview.strategy.toUpperCase()} ${labels[index]}`, `${usdMicro(leg.inputMicro) ?? "—"} for at least ${shares(leg.minimumOutputMicro) ?? "—"} shares`]),
                ["Network fee", `${sol(atomicReady.preview.networkFeeLamports) ?? "—"} SOL`],
                ["Account rent", `${sol(atomicReady.preview.accountRentLamports) ?? "—"} SOL`],
              ]} />
              {yesWarning}
            </> : <p className="bx-note">One transaction buys all three outcomes together, so the basket cannot end up half bought.</p>}
            <button type="button" className="btn btn-ghost btn-sm bx-wide" disabled={busy} onClick={() => void run.executeAtomic()}>
              {busy ? "Working…" : atomicReady ? `Approve all three buys · ${usdMicro(atomicReady.preview.spendMicro) ?? "—"}` : "Review the one-transaction buy"}
            </button>
            {atomicReady ? <button type="button" className="bx-quiet" disabled={busy} onClick={run.discardAtomic}>Discard these terms</button> : null}
          </div>
        ) : null}

        {prepared ? (
          <>
            <p className="bx-note">{run.quoteExpired ? "These terms expired before they were approved. Nothing was sent." : run.oneApproval.running ? `Buy ${step}: ${side} ${labels[prepared.preview.legIndex] ?? labels[active]}, at these terms.` : `Buy ${step}: ${side} ${labels[prepared.preview.legIndex] ?? labels[active]}. Your wallet will ask you to approve. These terms expire shortly.`}</p>
            <Terms rows={[
              ["You pay", usdMicro(prepared.preview.inputMicro)],
              [`Minimum ${side} shares`, shares(prepared.preview.minimumOutputMicro)],
              ["Network fee", `${sol(prepared.preview.networkFeeLamports) ?? "—"} SOL`],
              ["Account rent", `${sol(prepared.preview.accountRentLamports) ?? "—"} SOL`],
              ["Trading closes", formatUtcDateTime(prepared.preview.cutoffUnix)],
              ...(prepared.preview.outcome ? [
                [`If ${labels[prepared.preview.outcome.target]} wins, you get at least`, usdMicro(prepared.preview.outcome.winPayoutMicro)],
                ["If another outcome wins, at least", usdMicro(prepared.preview.outcome.otherwisePayoutMicro)],
              ] as Array<[string, string | null]> : []),
            ]} />
            {yesWarning}
          </>
        ) : null}

        {batchTerms ? (
          <>
            <p className="bx-note">{batch.expired ? "These terms expired before they were approved. Nothing was sent."
              : `One approval signs these ${batchWord(batchTerms.length)}. Each is sent in turn; if one does not go through, the rest are not sent.${batch.left > batchTerms.length ? ` The other ${countWord(batch.left - batchTerms.length)} need another approval afterwards.` : ""}`}</p>
            <Terms rows={[
              ...batchTerms.map((preview): [string, string | null] => [`${side} ${labels[preview.legIndex]}`, `${usdMicro(preview.inputMicro) ?? "—"} for at least ${shares(preview.minimumOutputMicro) ?? "—"} shares`]),
              ["You pay in total", usdMicro(sumOf(preview => preview.inputMicro))],
              ["Network fees", `${sol(sumOf(preview => preview.networkFeeLamports)) ?? "—"} SOL`],
              ["Account rent", `${sol(sumOf(preview => preview.accountRentLamports)) ?? "—"} SOL`],
              ["Trading closes", formatUtcDateTime(batchTerms[0]!.cutoffUnix)],
            ]} />
            {yesWarning}
          </>
        ) : null}

        {offering && lossOffer ? (
          <div className="bx-loss">
            <b>Finishing this basket now costs money</b>
            <p>Prices moved since the earlier buys. Buying {side} {labels[lossOffer.leg]} at today&rsquo;s price completes the basket at a guaranteed loss. Stopping here leaves an incomplete position that could lose more.</p>
            <Terms rows={[
              ["Loss locked in if you finish", usdMicro(lossOffer.lockedLossMicro)],
              ["Worst case if you stop", usdMicro(lossOffer.worstIfStoppedMicro)],
            ]} />
            <label className="bx-check">
              <input type="checkbox" checked={run.lossAccepted} onChange={event => run.setLossAccepted(event.target.checked)} />
              <span>I understand finishing locks in a loss of {usdMicro(lossOffer.lockedLossMicro)}.</span>
            </label>
            <button type="button" className="btn btn-buy" disabled={busy || !run.lossAccepted} onClick={() => void run.prepare(lossOffer.leg, true)}>
              {busy ? "Preparing…" : `Review buy ${step} at a loss`}
            </button>
            {onSellInstead ? <button type="button" className="bx-quiet" disabled={busy} onClick={onSellInstead}>Sell back what I hold instead</button>
              : <Link href={`/basket/${inspection.id}#sell-back`} className="bx-quiet">Sell back what I hold instead</Link>}
          </div>
        ) : null}

        {run.oneApproval.running ? <>
          <p className="bx-note" role="status">{run.oneApproval.confirming ? "Confirming" : prepared ? "Sending" : "Preparing"} buy {step}. {total === 1 ? "You approved it; it is sent with a fresh price." : `You approved ${allOf(total)}; each is sent on its own with a fresh price.`}</p>
          <button type="button" className="btn btn-ghost btn-sm bx-wide" onClick={run.oneApproval.stop}>Stop after this step</button>
        </> : run.oneApproval.stopped && !finished ? <p className="bx-note" role="status">{run.oneApproval.stopped}</p> : null}
        {batch.running ? <>
          <p className="bx-note" role="status">{batch.confirming ? "Confirming" : "Sending"} buy {step}. One approval signed {batchWord(batch.size)}; each is sent in turn, after the one before it confirms.</p>
          {batch.waiting > 0 ? <button type="button" className="btn btn-ghost btn-sm bx-wide" onClick={batch.stop}>Do not send the rest</button> : null}
        </> : batch.stopped && !finished ? <p className="bx-note" role="status">{batch.stopped}</p> : null}
        {run.oneApproval.available && !run.oneApproval.running && !batch.running && !batchTerms && canStart ? <>
          <button type="button" className="btn btn-buy" disabled={busy} onClick={run.oneApproval.start}>{total === 1 ? "Buy with one approval" : bought === 0 ? `Buy ${allOf(total)} with one approval` : total - bought === 1 ? "Buy the last one" : `Buy the remaining ${countWord(total - bought)} with one approval`}</button>
          <p className="bx-note">{total - bought <= 1 ? "One approval, one transaction." : `One approval, ${countWord(total - bought)} transactions. If a buy does not go through, the run stops and you choose what happens next.`}</p>
        </> : null}

        {run.oneApproval.running || batch.running ? null : run.needsStatusCheck ? (
          <button type="button" className="btn btn-buy" disabled={busy} onClick={() => void run.reconcile()}>{busy ? "Checking…" : "Check transaction status"}</button>
        ) : prepared && !run.quoteExpired && run.canPrepare ? (
          <button type="button" className="btn btn-buy" disabled={busy} onClick={() => void run.sign()}>{busy ? "Waiting for wallet…" : `Approve buy ${step} · ${usdMicro(prepared.preview.inputMicro) ?? ""}`}</button>
        ) : prepared && run.quoteExpired && run.canPrepare ? (
          <button type="button" className="btn btn-buy" disabled={busy} onClick={() => { run.discardPrepared(); void run.prepare(active); }}>{busy ? "Preparing…" : `Get fresh terms for buy ${step}`}</button>
        ) : batchTerms && !batch.expired && run.canPrepare ? (
          <button type="button" className="btn btn-buy" disabled={busy} onClick={() => void batch.sign()}>{busy ? "Waiting for wallet…" : `Approve ${batchWord(batchTerms.length)} · ${usdMicro(sumOf(preview => preview.inputMicro)) ?? ""}`}</button>
        ) : batchTerms && run.canPrepare ? (
          <button type="button" className="btn btn-buy" disabled={busy} onClick={() => { batch.discard(); void batch.prepare(); }}>{busy ? "Preparing…" : `Get fresh terms for these ${batchWord(batchTerms.length)}`}</button>
        ) : canStart ? <>
          {batch.offered ? <button type="button" className={run.oneApproval.available ? "btn btn-ghost btn-sm bx-wide" : "btn btn-buy"} disabled={busy} onClick={() => void batch.prepare()}>{busy ? "Preparing…" : batch.count === total ? `Review ${allOf(total)} buys · one approval` : batch.count === batch.left ? `Review the remaining ${batchWord(batch.count)} · one approval` : `Review the next ${batchWord(batch.count)} · one approval`}</button> : null}
          <button type="button" className={run.oneApproval.available || batch.offered ? "btn btn-ghost btn-sm bx-wide" : "btn btn-buy"} disabled={busy} onClick={() => void run.prepare(active)}>{busy ? "Preparing…" : run.oneApproval.available || batch.offered ? `Approve each buy separately · ${step}` : `Review buy ${step} · ${side} ${labels[active]}`}</button>
        </> : null}
        {batchTerms ? <button type="button" className="bx-quiet" disabled={busy} onClick={batch.discard}>{batch.expired ? "Discard expired terms" : "Discard these terms"}</button> : null}
        {!run.needsStatusCheck && !finished && !run.settled && legs[active]?.status === "failed" ? <>
          <p className="bx-note">The last attempt for {side} {labels[active]} did not go through. Checking it again confirms nothing was bought before another try.</p>
          <button type="button" className="btn btn-ghost btn-sm bx-wide" disabled={busy} onClick={() => void run.reconcile()}>{busy ? "Checking…" : "Check the failed transaction"}</button>
        </> : null}
        {prepared && !run.oneApproval.running ? <button type="button" className="bx-quiet" disabled={busy} onClick={run.discardPrepared}>{run.quoteExpired ? "Discard expired terms" : "Discard these terms"}</button> : null}

        {run.error ? <p role="alert" className="bx-error">{run.error}</p> : null}
      </div>

      {variant === "ticket" && finished ? <BoughtBox inspection={inspection} expired={run.positionExpired} labels={labels} /> : null}
      {variant === "ticket" && !finished ? (
        <p className="assure">
          {run.needsRecovery ? <>You hold part of this {backing === null ? "basket" : "position"}. <Link className="bx-link" href={`/basket/${inspection.id}`}>See your options</Link>, including selling back.</>
            : total === 1 ? "One buy, with a price limit. If the price moves past it, nothing is bought."
            : run.oneApproval.running ? `The ${count} buys are separate transactions, so the ${backing === null ? "basket" : "position"} can end up part bought. If one stops, you choose what happens next.`
            : batch.running || batch.offered || batchTerms ? `One approval can sign up to four buys. They are still separate transactions, so the ${backing === null ? "basket" : "position"} can end up part bought. If one stops, you choose what happens next.`
            : "Each buy needs its own approval. If one stops, you choose what happens next."}
        </p>
      ) : null}
    </div>
  );
}

function BoughtBox({ inspection, expired, labels }: { inspection: TrackedBasketInspection; expired: boolean; labels: string[] }) {
  const paid = usdMicro(inspection.receipts?.acquisitionMicro) ?? (expired ? null : usdMicro(inspection.position.exposure.remainingCost?.amount));
  const minimum = expired || inspection.position.unresolved ? null : usdMicro(inspection.position.exposure.worstEstimatedPayout?.amount);
  const target = inspection.targetLeg ?? null;
  if (target !== null) {
    const wins = expired || inspection.position.unresolved ? null : usdMicro(inspection.position.exposure.outcomes[target]?.estimatedPayout?.amount);
    return (
      <>
        <div className="done-box" role="status">
          <span className="muted">{paid ? `You paid ${paid}.` : "Bought and confirmed."}{wins ? ` If ${labels[target]} wins you get` : ""}</span>
          {wins ? <b className="fig">{wins}</b> : null}
          <p>{wins ? `If another outcome wins you get ${minimum ?? "$0.00"}, if the market resolves normally.` : "Open the position to see what each outcome pays."}</p>
        </div>
        <Link className="btn btn-buy" href={`/basket/${inspection.id}`}>See this position</Link>
        <Link className="btn btn-ghost bx-wide" href="/positions">Open portfolio</Link>
      </>
    );
  }
  return (
    <>
      <div className="done-box" role="status">
        <span className="muted">{paid ? `You paid ${paid}.` : `${allBuysAre(inspection.basket.legs.length)} confirmed.`}{minimum ? " You get back at least" : ""}</span>
        {minimum ? <b className="fig">{minimum}</b> : null}
        <p>{minimum ? "if the market resolves normally, whichever outcome wins." : "Open the basket to see what each outcome pays."}</p>
      </div>
      <Link className="btn btn-buy" href={`/basket/${inspection.id}`}>See this basket</Link>
      <Link className="btn btn-ghost bx-wide" href="/positions">Open portfolio</Link>
    </>
  );
}

function BasketRunInner({ inspection, market, variant, onChange, onFinished }: {
  inspection: TrackedBasketInspection; market: ScannerMarket | null; variant: "ticket" | "page"; onChange: () => void; onFinished: () => void;
}) {
  const run = useBasketRun({ inspection, market, onChange });
  const finished = run.finished;
  useEffect(() => { if (finished) onFinished(); }, [finished, onFinished]);
  const labels = basketLabels(market, inspection.basket.legs.length);
  return (
    <>
      <BasketRunPanel run={run} inspection={inspection} labels={labels} variant={variant} showLegs />
      {variant === "page" ? <BasketExitPanel run={run} inspection={inspection} labels={labels} /> : null}
    </>
  );
}

export function BasketRun({ id, variant, market, onComplete }: BasketRunProps) {
  const [nonce, setNonce] = useState(0);
  const configured = backendUrl();
  const opened = useTrackedBasket(id, nonce);
  const inspection = opened.state.phase === "ready" ? opened.state.data : null;
  const group = inspection?.groupAddress ?? null;
  const ownMarket = useLoad(market === undefined && configured.ok && group ? group : null, signal => {
    if (!configured.ok || !group) return Promise.reject(new Error("Market names are unavailable."));
    return readScannerMarket({ backend: configured.origin, group, signal });
  });
  const resolved = market !== undefined ? market : ownMarket.phase === "ready" ? ownMarket.data : null;
  const completeRef = useRef(onComplete);
  useEffect(() => { completeRef.current = onComplete; });
  const announced = useRef(false);
  const [onFinished] = useState(() => () => {
    if (announced.current) return;
    announced.current = true;
    completeRef.current?.();
  });
  const [refresh] = useState(() => () => setNonce(value => value + 1));

  if (opened.gate) {
    return (
      <div className={`bx-run bx-run-${variant}`}>
        <p className="bx-note" role="status">{opened.gate === "no_wallet" ? "Connect the wallet that recorded this basket to carry on." : opened.message}</p>
        {opened.gate === "no_wallet" || opened.gate === "wrong_network" ? <WalletDialogButton className="btn btn-buy">{opened.gate === "wrong_network" ? "Switch to Devnet" : "Connect wallet"}</WalletDialogButton> : null}
      </div>
    );
  }
  if (opened.state.phase === "error") return <div className={`bx-run bx-run-${variant}`}><p role="alert" className="bx-error">{opened.state.message}</p></div>;
  if (!inspection) return <div className={`bx-run bx-run-${variant}`} aria-busy="true"><div className="skel"><i /><i /><i /></div><p className="sr-only" role="status">Reading the basket.</p></div>;
  return (
    <>
      {opened.state.phase === "ready" && opened.state.refreshError ? <p role="status" className="bx-note">Update failed, retrying. Showing the last loaded basket.</p> : null}
      <BasketRunInner key={`${inspection.wallet}:${inspection.id}:${inspection.version}`} inspection={inspection} market={resolved} variant={variant} onChange={refresh} onFinished={onFinished} />
    </>
  );
}
