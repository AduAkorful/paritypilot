"use client";

import { supportedOutcomeCount } from "@paritypilot/domain";
import { allBuysAre, allOf, countWord } from "@/lib/outcomes";
import { AlertMeButton } from "@/components/panel-dialog";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { AUTOMATIC_BASKET_LIMIT_MICRO, AUTOMATIC_WALLET_MARKET_LIMIT_MICRO, calculateStrategyPayouts, DEFAULT_SLIPPAGE_BPS, MAX_BUDGET_MICRO, minimumFillExposure, PRESET_BUDGETS_MICRO, profitRate, type Scenario, type ScannerMarket } from "@paritypilot/domain";
import { ExposureTable } from "@/components/basket-exposure";
import { outcomeClass } from "@/components/parity-bar";
import { TermHint } from "@/components/term-hint";
import { WalletDialogButton } from "@/components/wallet-dialog";
import { useActionScope } from "@/lib/action-scope";
import { backendUrl } from "@/lib/backend";
import { glossary } from "@/lib/glossary";
import { listenForMarketChanges } from "@/lib/live-events";
import { useLiveWallet } from "@/lib/live-session";
import { useLoad, usePollingLoad, type SeededLoad } from "@/lib/load";
import { shares, signedUsdMicro, usdMicro } from "@/lib/money";
import { daysLabel, perDayLabel, yearLabel } from "@/lib/profit-rate";
import { useClockMs, useQuoteClock } from "@/lib/quote-clock";
import { budgetInputText, budgetMessage, quoteReasonLabel, readBudget, reasonLine } from "@/lib/rows";
import { guestBatchTesting } from "@/wallet/basket-batch";
import { mandateStore } from "@/wallet/basket-mandate";
import { readBasketSizingView, readScannerMarket, type ScannerSizeView } from "@/scanner/client";
import { trackManualBasket } from "@/wallet/basket-client";
import { readMarketAvailability } from "@/wallet/market-availability";

// The buying steps carry the transaction-signing code. Someone who is only looking never needs it, so it is
// fetched once a wallet is connected (ahead of the click) or when a basket is already being bought.
const loadBasketRun = () => import("@/components/basket-run");
const BasketRun = dynamic(() => loadBasketRun().then(module => module.BasketRun), {
  ssr: false,
  loading: () => <div className="skel" role="status" aria-label="Loading the buying steps"><i /><i style={{ height: 64 }} /><i /></div>,
});

type Side = "yes" | "no";
type Recorded = { id: string; wallet: string; budget: bigint; strategy: Side };

const QUICK_AMOUNTS_MICRO = [...PRESET_BUDGETS_MICRO, MAX_BUDGET_MICRO] as const;
const NO_PROFIT = "No profitable basket at this amount right now — try a different amount.";

const sideName = (side: Side) => `${side.toUpperCase()} basket`;
const positiveMicro = (value: string | null | undefined) => /^[1-9]\d*$/.test(value ?? "");
const shortUsd = (value: bigint) => (usdMicro(value) ?? "").replace(/\.00$/, "");

function storedAcceptance(terms: string | null): string | null {
  try { return typeof window !== "undefined" && terms && sessionStorage.getItem(`paritypilot.manual-risk.${terms}`) === "accepted" ? terms : null; }
  catch { return null; }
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

/**
 * Everything the buy ticket knows: the live quote for the chosen side and amount, the other side at the same amount,
 * the checks a basket must pass before it is recorded, and the recorded basket once there is one.
 * The market page reads it too, so the wider panels beside the ticket show the same quote.
 */
export function useBuyTicket({ group, budget, strategy, initialMarket, initialSize }: {
  group: string; budget: bigint; strategy: Side;
  initialMarket: ScannerMarket | null; initialSize: SeededLoad<ScannerSizeView> | null;
}) {
  const configured = backendUrl();
  const beginAction = useActionScope();
  const { wallet, matches } = useLiveWallet();
  const session = wallet.session;
  const connected = session !== null;
  useEffect(() => {
    if (connected) loadBasketRun().catch(() => { /* The panel retries the download when it is shown. */ });
  }, [connected]);
  const [quoteNonce, setQuoteNonce] = useState(0);
  const sizingKey = `${group}:${budget}:${strategy}`;
  // Market and sizing come from one backend observation, so the quote and the prices beside it always agree.
  const view = usePollingLoad(configured.ok ? sizingKey : null, signal => {
    if (!configured.ok) return Promise.reject(new Error(configured.reason));
    return readBasketSizingView({ backend: configured.origin, group, budgetMicro: budget, slippageBps: DEFAULT_SLIPPAGE_BPS, strategy, compare: true, signal });
  }, quoteNonce, 15_000, initialSize?.key === sizingKey ? initialSize : undefined);
  useEffect(() => listenForMarketChanges(() => setQuoteNonce(value => value + 1), group), [group]);

  const marketSeed: SeededLoad<ScannerMarket> | undefined = initialMarket && group === initialMarket.groupAddress ? { key: group, data: initialMarket } : undefined;
  const reviewedLoad = usePollingLoad(configured.ok ? group : null, signal => {
    if (!configured.ok) return Promise.reject(new Error(configured.reason));
    return readScannerMarket({ backend: configured.origin, group, budgetMicro: budget, signal });
  }, 0, 12_000, marketSeed);
  const reviewed = reviewedLoad.data;
  const riskVersion = reviewed?.review.resolutionModel === "exactly_one_yes_all_no_on_cancellation" ? reviewed.decisionVersion : undefined;

  const permission = useLoad(configured.ok ? group : null, async signal => {
    if (!configured.ok) return false;
    if (process.env.NEXT_PUBLIC_HOSTED_DEVNET_EXECUTION === "1") {
      return (await readMarketAvailability(configured.origin, group, signal)).buy.enabled;
    }
    const response = await fetch(`${configured.origin}/capabilities`, { signal, cache: "no-store" });
    return response.ok && (await response.json()).manualTrade === true;
  });
  const canBuy = permission.phase === "ready" && permission.data;

  const terms = session ? `${session.kind}:${session.publicKey}:${group}:${budget}:${strategy}` : null;
  const yesTerms = terms && riskVersion !== undefined ? `${terms}:${riskVersion}` : null;
  // Acknowledgements belong to one wallet, market, amount and side. Changing any of them starts again.
  const scope = `${session?.kind}:${session?.publicKey}:${group}:${budget}:${strategy}`;
  const [seenScope, setSeenScope] = useState(scope);
  const [acceptedTerms, setAcceptedTerms] = useState<string | null>(() => storedAcceptance(terms));
  const [yesAcceptance, setYesAcceptance] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [recorded, setRecorded] = useState<Recorded | null>(null);
  const [runComplete, setRunComplete] = useState(false);
  if (seenScope !== scope) {
    setSeenScope(scope);
    setAcceptedTerms(storedAcceptance(terms));
    setYesAcceptance(null);
    setError(null);
    setBusy(false);
  }
  const accepted = terms !== null && acceptedTerms === terms;
  const acceptsCancellation = strategy === "no" || (yesTerms !== null && yesTerms === yesAcceptance);

  const row = view.data?.market ?? reviewed;
  const canSize = Boolean(row && row.approvalStatus === "approved" && row.integrityOk && row.lifecycle === "active");
  const heldReason = !row ? "" : row.lifecycle === "resolved" || row.lifecycle === "cancelled" || row.lifecycle === "resolution_pending"
    ? "Trading has closed for this market."
    : reasonLine(row);
  const quote = view.data?.sizing ?? null;
  const sizingError = view.error ?? view.data?.sizingError ?? null;
  const scenario = quote?.scenarios.find(item => item.budgetMicro === budget.toString() && item.strategy === strategy) ?? null;
  const otherSide = quote?.comparison?.scenarios.find(item => item.budgetMicro === budget.toString() && item.strategy !== strategy) ?? null;
  const benchmarks = quote?.scenarios
    .filter(item => item.budgetMicro === budget.toString() || PRESET_BUDGETS_MICRO.some(preset => preset.toString() === item.budgetMicro))
    .sort((left, right) => BigInt(left.budgetMicro) < BigInt(right.budgetMicro) ? -1 : BigInt(left.budgetMicro) > BigInt(right.budgetMicro) ? 1 : 0) ?? [];
  // The shared clock decides expiry, so the server-rendered ticket and the first client render always agree.
  const expired = useQuoteClock(quote?.validUntilUnix ?? null);
  const scannerNoQualifies = strategy === "no" && row?.quoteFresh === true && row.quoteEligible && row.budgetMicro === budget.toString() &&
    /^\d+$/.test(row.protectedSurplusMicro ?? "") && BigInt(row.protectedSurplusMicro!) > 0n;
  const spendNeeded = BigInt(scenario?.inputMicro ?? budget.toString());
  const fundsReady = (wallet.balances?.solLamports ?? 0n) > 0n && (wallet.balances?.musdcMicro ?? 0n) >= spendNeeded;
  const hasPositiveEstimate = scenario?.status === "estimate" && positiveMicro(scenario.protectedSurplusMicro);
  // An automatically listed market takes smaller baskets; the server enforces the same limit.
  const basketLimit = row?.reviewedBy === "automatic" ? AUTOMATIC_BASKET_LIMIT_MICRO : MAX_BUDGET_MICRO;
  const withinLimit = budget <= basketLimit;
  const canRecord = session !== null && canSize && canBuy && withinLimit && fundsReady && accepted && acceptsCancellation && (hasPositiveEstimate || scannerNoQualifies) && !busy;

  const unmet: string[] = [];
  if (!canBuy) unmet.push(permission.phase === "ready" ? "Buying is turned off for this market right now." : permission.phase === "error" ? "Buying availability could not be checked. Refresh to try again." : "Checking whether buying is available…");
  if (!withinLimit) unmet.push(`This market was listed automatically, so a basket here is limited to ${usdMicro(basketLimit)}.`);
  if (!hasPositiveEstimate && !scannerNoQualifies) unmet.push(!quote ? "Waiting for a current quote." : expired ? "The quote expired. A fresh one is on its way." : NO_PROFIT);
  if (!wallet.balances) unmet.push(wallet.balanceError ? "Your Devnet balances could not be read. Open the wallet to retry." : "Reading your Devnet balances…");
  else {
    if (wallet.balances.solLamports <= 0n) unmet.push("Add Devnet SOL to pay network fees.");
    if ((wallet.balances.musdcMicro ?? 0n) < spendNeeded) unmet.push(`Add test USDC: this basket needs ${usdMicro(spendNeeded)} and the wallet holds ${usdMicro(wallet.balances.musdcMicro ?? 0n)}.`);
  }
  if (strategy === "yes" && !acceptsCancellation) unmet.push(yesTerms === null ? "YES baskets need a current market review that confirms the cancellation rules." : "Confirm that a cancelled market pays this YES basket nothing.");
  if (!accepted) unmet.push("Confirm that the buys run as separate trades.");

  const acceptSeparateTrades = (checked: boolean) => {
    setAcceptedTerms(checked ? terms : null);
    if (!terms) return;
    try {
      const key = `paritypilot.manual-risk.${terms}`;
      if (checked) sessionStorage.setItem(key, "accepted");
      else sessionStorage.removeItem(key);
    } catch { /* The current session can still acknowledge. */ }
  };

  const record = async () => {
    if (!canRecord || !row || !configured.ok || !session) return;
    setBusy(true);
    setError(null);
    const signal = beginAction();
    const publicKey = session.publicKey;
    const kind = session.kind;
    try {
      const memo = `${budget}:${strategy}:${riskVersion ?? ""}`;
      const requestId = rememberRequest(publicKey, row.groupAddress, memo);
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
      sessionStorage.removeItem(requestKey(publicKey, row.groupAddress, memo));
      setRunComplete(false);
      // A wallet that signs inside the page turns this click into the one approval for every buy.
      // Under the batch test switch the guest wallet reviews and approves a batch, as a browser wallet would.
      if (kind === "guest" && !guestBatchTesting()) mandateStore.grant(created.id, publicKey, budget.toString());
      setRecorded({ id: created.id, wallet: publicKey, budget, strategy });
      setBusy(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The basket was not recorded.");
      setBusy(false);
    }
  };

  // A recorded basket belongs to the wallet that recorded it; another wallet starts with a fresh ticket.
  const run = recorded && session?.publicKey === recorded.wallet ? recorded : null;
  // The URL carries the amount and side, so a reload or a shared link opens the same ticket.
  const select = (micro: bigint, side: Side) => {
    window.history.replaceState(null, "", `/market/${group}?budget=${micro.toString()}&strategy=${side}`);
  };

  return {
    group, budget, strategy, configured, wallet, session, row, market: view.data?.market ?? null, canSize, heldReason,
    loading: view.loading, refreshing: view.refreshing, loadError: view.error, quote, sizingError, scenario, otherSide, benchmarks, expired,
    hasPositiveEstimate, scannerNoQualifies, canBuy, permissionPhase: permission.phase, fundsReady, spendNeeded,
    accepted, acceptSeparateTrades, yesTerms, acceptsCancellation, acceptCancellation: (checked: boolean) => setYesAcceptance(checked ? yesTerms : null),
    unmet, canRecord, basketLimit, busy, error, record, run, runComplete,
    completeRun: () => setRunComplete(true),
    buyAnother: () => { setRecorded(null); setRunComplete(false); },
    refreshQuote: () => setQuoteNonce(value => value + 1),
    select,
  };
}

export type BuyTicketState = ReturnType<typeof useBuyTicket>;

function sideLine(scenario: Scenario | null, expired: boolean): { text: string; good: boolean } {
  if (!scenario) return { text: "No quote yet", good: false };
  void expired;
  if (scenario.status !== "estimate") return { text: "No estimate", good: false };
  if (positiveMicro(scenario.protectedSurplusMicro)) return { text: `${signedUsdMicro(scenario.protectedSurplusMicro)} minimum`, good: true };
  return { text: "No profit now", good: false };
}

function leadingSide(current: Scenario | null, other: Scenario | null): Side | null {
  const candidates = [current, other].filter((item): item is Scenario => item !== null && item.status === "estimate" && positiveMicro(item.protectedSurplusMicro));
  if (candidates.length === 0) return null;
  return candidates.reduce((best, item) => BigInt(item.protectedSurplusMicro!) > BigInt(best.protectedSurplusMicro!) ? item : best).strategy;
}

/** The buy ticket beside the market: side, amount, live figures, the checks, then the buys in place. */
export function BuyTicket({ ticket, onBackOutcome }: { ticket: BuyTicketState; /** Where to go when no basket pays: the single-outcome prices. */ onBackOutcome?: () => void }) {
  const t = ticket;
  return (
    <aside className="card ticket mt-ticket" id="ticket" aria-label="Buy a basket">
      {t.run ? <Running ticket={t} run={t.run} /> : <Composer ticket={t} onBackOutcome={onBackOutcome} />}
    </aside>
  );
}

function Running({ ticket: t, run }: { ticket: BuyTicketState; run: Recorded }) {
  const word = run.strategy.toUpperCase();
  const count = t.row?.outcomeLabels.length ?? 0;
  return <>
    <h3>{t.runComplete ? "Basket bought" : `Buying ${word} basket`} <span className={`chip${t.runComplete ? " good" : ""}`}>{t.runComplete ? `${count} of ${count}` : shortUsd(run.budget)}</span></h3>
    {t.runComplete ? <div className="done-box" role="status"><span className="muted">{word} basket · up to {usdMicro(run.budget)} spent</span><b className="fig mt-done">{allBuysAre(count).replace(/ (is|are)$/, "")} confirmed</b><p>The basket page shows what it pays in each result and when it settles.</p></div> : null}
    <div className="mt-run">
      <BasketRun id={run.id} variant="ticket" market={t.row} onComplete={t.completeRun} />
    </div>
    {t.runComplete ? <>
      <Link className="btn btn-buy" href={`/basket/${run.id}`}>See this basket</Link>
      <Link className="btn btn-ghost mt-wide" href="/positions">Open Portfolio</Link>
      <button type="button" className="btn btn-ghost mt-wide" onClick={t.buyAnother}>Buy another</button>
    </> : <>
      <p className="assure">Keep this tab open while the buys run. If one stops, you choose what happens next.</p>
      <p className="mt-note">You can leave and come back: <Link className="pp-link" href={`/basket/${run.id}`}>open this basket</Link>. It is also listed in <Link className="pp-link" href="/positions">Portfolio</Link>.</p>
    </>}
  </>;
}

function Composer({ ticket: t, onBackOutcome }: { ticket: BuyTicketState; onBackOutcome?: () => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [reason, setReason] = useState<string | null>(null);
  const timer = useRef<number | null>(null);
  useEffect(() => () => { if (timer.current !== null) window.clearTimeout(timer.current); }, []);
  const now = useClockMs();
  const { budget, strategy, row, scenario, quote, expired } = t;
  const word = strategy.toUpperCase();

  const apply = (micro: bigint, side: Side = strategy) => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    setReason(null);
    setDraft(null);
    if (micro !== budget || side !== strategy) t.select(micro, side);
  };
  const commit = (text: string) => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    const parsed = readBudget(text);
    if (!parsed.ok) { setReason(budgetMessage(parsed.reason)); return; }
    apply(parsed.micro);
  };
  const type = (text: string) => {
    setDraft(text);
    setReason(null);
    if (timer.current !== null) window.clearTimeout(timer.current);
    // Quote the typed amount once typing pauses, so each keystroke does not ask for a new quote.
    timer.current = window.setTimeout(() => commit(text), 700);
  };

  if (!t.configured.ok) return <><h3>Buy a basket</h3><p className="mt-note">{t.configured.reason}</p></>;
  if (!row) {
    return <>
      <h3>Buy a basket</h3>
      {t.loadError ? <p className="mt-msg" role="status">{t.loadError} Retrying automatically.</p> : <div className="skel" aria-hidden="true"><i /><i /><i style={{ height: 64 }} /><i /></div>}
      {!t.loadError ? <p className="sr-only" role="status">Reading the market and pricing the basket.</p> : null}
    </>;
  }
  if (!t.canSize) {
    return <>
      <h3>Buy a basket <span className="chip warn">Not available</span></h3>
      <p className="mt-note" role="status">{t.heldReason}</p>
      <p className="mt-note">Nothing can be bought here until this clears. Prices and the rules stay on this page.</p>
      <Link className="btn btn-ghost mt-wide" href={`/scanner?budget=${budget}&strategy=${strategy}`}>Back to markets</Link>
    </>;
  }

  const estimate = scenario?.status === "estimate" ? scenario : null;
  // The last quote stays on screen while a newer one loads; buying prices the basket again first.
  const figuresHidden = !quote || !estimate;
  const status = !quote ? t.sizingError ?? "Waiting for a quote."
    : !estimate ? (scenario?.reason ? quoteReasonLabel(scenario.reason) : "No estimate at this amount.")
    : null;
  const positive = !figuresHidden && t.hasPositiveEstimate;
  const lead = leadingSide(scenario, t.otherSide);
  // No settlement time is announced onchain, so the rate runs to the end of trading and says so.
  const rate = positive && now > 0 && scenario?.inputMicro && scenario.protectedSurplusMicro
    ? profitRate(BigInt(scenario.protectedSurplusMicro), BigInt(scenario.inputMicro), row.endUnix, Math.floor(now / 1000)) : null;
  const seconds = quote && !expired && now > 0 ? Math.max(0, Math.ceil((quote.validUntilUnix * 1000 - now) / 1000)) : null;
  const money = (value: string | null | undefined) => (figuresHidden ? null : usdMicro(value, true)) ?? "Unavailable";
  const balance = t.session ? (t.wallet.balances ? `Balance ${usdMicro(t.wallet.balances.musdcMicro ?? 0n)}` : t.wallet.balanceError ? "Balance unavailable" : "Reading balance…") : "Wallet not connected";
  const sides = { [strategy]: scenario, [strategy === "yes" ? "no" : "yes"]: t.otherSide } as Record<Side, Scenario | null>;
  const cancellationVerified = row.review.resolutionModel === "exactly_one_yes_all_no_on_cancellation";
  // Nobody has read an automatically listed market's rules, so the figure names its assumption.
  const automatic = row.reviewedBy === "automatic";

  return <>
    <h3>Buy a basket {lead ? <span className="chip side">{lead.toUpperCase()} pays more</span> : quote && !expired ? <span className="chip">No profit now</span> : null}</h3>
    {onBackOutcome && quote && !expired && !lead && !t.scannerNoQualifies ? <p className="mt-note mt-alt" role="status">
      {estimate ? "No basket beats the fees at this amount." : "There is no basket to buy at this amount right now."} You can still <button type="button" className="pp-link" onClick={onBackOutcome}>back one outcome</button>, at the price shown beside each.
    </p> : null}
    <div className="sidepick" role="group" aria-label="Basket side">
      {(["yes", "no"] as const).map(side => {
        const line = sideLine(sides[side], expired);
        return <button key={side} type="button" aria-pressed={side === strategy} disabled={t.busy} onClick={() => apply(budget, side)}>
          <b>{sideName(side)}</b><span className={line.good ? "good" : undefined}>{line.text}</span>
        </button>;
      })}
    </div>
    <div className="amount">
      <label htmlFor="mt-amount"><span>Amount</span><span>{balance}</span></label>
      <div className="amount-row">
        <span aria-hidden="true">$</span>
        <input id="mt-amount" inputMode="decimal" autoComplete="off" placeholder="0.00" aria-label="Amount to spend, in dollars of test USDC" aria-describedby="mt-amount-help" aria-invalid={reason ? true : undefined}
          value={draft ?? budgetInputText(budget)} disabled={t.busy}
          onChange={event => type(event.target.value)}
          onBlur={event => { if (draft !== null) commit(event.target.value); }}
          onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); commit(event.currentTarget.value); } }} />
      </div>
      <div className="quick" role="group" aria-label="Quick amounts">
        {QUICK_AMOUNTS_MICRO.filter(amount => amount <= t.basketLimit).map(amount => <button key={amount.toString()} type="button" aria-pressed={budget === amount} disabled={t.busy} onClick={() => apply(amount)}>{shortUsd(amount)}</button>)}
      </div>
    </div>
    {/* The warning and the help text share one slot, so a problem with the amount never pushes the Buy button down. */}
    <div className="mt-help">
      <p id="mt-amount-help" className="mt-fine" data-covered={reason ? true : undefined}>{t.basketLimit < MAX_BUDGET_MICRO
        ? <>Up to {usdMicro(t.basketLimit)} a basket and {usdMicro(AUTOMATIC_WALLET_MARKET_LIMIT_MICRO)} per wallet here, because this market was listed automatically.</>
        : <>Up to {usdMicro(MAX_BUDGET_MICRO)} a basket on Devnet for now.</>} The market may fill less; the quote shows whether this amount works.</p>
      {reason ? <p className="mt-fine mt-help-warn" role="status">{reason}</p> : null}
    </div>

    {/* The rows stay while a quote is missing or refreshing; only their amounts wait. */}
    <div className="legs" aria-label="The buys, one per outcome">
      {row.outcomeLabels.map((label, index) => {
        const spend = figuresHidden ? null : usdMicro(estimate?.allocations?.[index]?.inputMicro);
        return <div key={index} className={outcomeClass(index)}>
          <i className="dot" />{word} {label ?? `Outcome ${index + 1}`}
          <span className="num">{spend ?? "—"}</span>
        </div>;
      })}
    </div>
    <div className="sums">
      <div><span>You pay</span><b className="num">{money(scenario?.inputMicro)}</b></div>
      <div><span>Minimum payout, any result</span><b className="num">{money(scenario?.protectedPayoutMicro)}</b></div>
      <div><span>If the market is cancelled</span><b className="num">{money(scenario?.cancellationPayoutMicro)}</b></div>
      {automatic ? <div><span>If the creator never names a result</span><b>Nothing pays</b></div> : null}
      <div className={`key${positive ? "" : " bad"}${figuresHidden ? " mt-wait" : ""}`}>
        <span>{automatic ? "Minimum profit if it settles normally" : "Minimum profit"}<small>{figuresHidden ? status : positive
          ? (signedUsdMicro(scenario?.optimisticSurplusMicro) ? `Up to ${signedUsdMicro(scenario?.optimisticSurplusMicro)} if prices hold` : "After fees, if the market resolves normally")
          : "This side costs more than it pays"}</small></span>
        <b className="fig">{figuresHidden ? "—" : signedUsdMicro(scenario?.protectedSurplusMicro) ?? "—"}</b>
      </div>
      {rate ? <div><span>Profit per day<small className="mt-rate">{daysLabel(rate)} until trading closes; settlement can come later</small></span><b className="num">{perDayLabel(rate)} · {yearLabel(rate)}</b></div> : null}
    </div>
    <p className="mt-quote" role="status">
      <span>{expired ? "Updating the quote…" : seconds !== null ? <>Quote good for <span className="num">{seconds}s</span>{t.refreshing ? " · refreshing" : ""}</> : t.refreshing || t.loading ? "Getting a quote…" : status ?? "Live quote"}</span>
      <button type="button" className="pp-link" onClick={t.refreshQuote}>Refresh</button>
    </p>
    {t.scannerNoQualifies && !scenario ? <p className="mt-note">The market quote for this NO basket is profitable at this amount. Detailed pricing is catching up; a fresh price is checked before any funds move.</p> : null}
    {strategy === "yes" ? <p className="mt-msg">{cancellationVerified
      ? `If the market is cancelled, this YES basket pays ${usdMicro(0n)}. Everything you spend is at risk.`
      : "What a cancelled market pays a YES basket is not verified for this market."}</p> : null}

    {!t.session ? <>
      <WalletDialogButton className="btn btn-buy" next={`/market/${t.group}?budget=${budget}&strategy=${strategy}`}>Connect wallet to buy</WalletDialogButton>
      <p className="assure">Looking is free. You only connect to buy. Devnet test funds only.</p>
    </> : <>
      {strategy === "yes" ? <label className="mt-ack warn">
        <input type="checkbox" disabled={t.yesTerms === null || t.busy} checked={t.acceptsCancellation} onChange={event => t.acceptCancellation(event.target.checked)} />
        <span>If this market is cancelled, my YES basket pays {usdMicro(0n)}. I understand I can lose everything I spend.{t.yesTerms === null ? " YES baskets need a current review that verifies these rules." : ""}</span>
      </label> : null}
      <label className="mt-ack">
        <input type="checkbox" checked={t.accepted} disabled={t.busy} onChange={event => t.acceptSeparateTrades(event.target.checked)} />
        <span>I understand the {countWord(row.outcomeLabels.length)} buys run as separate trades. If one does not go through, the basket is incomplete and can lose money.</span>
      </label>
      <button type="button" className="btn btn-buy mt-buy" disabled={!t.canRecord} aria-describedby={!t.canRecord && !t.busy && t.unmet.length ? "mt-unmet" : undefined} onClick={() => void t.record()}>
        {t.busy ? "Recording basket…" : `Buy ${word} basket · ${usdMicro(scenario?.inputMicro ?? budget)}`}
      </button>
      {!t.canRecord && !t.busy && t.unmet.length ? <div id="mt-unmet" className="mt-checks" role="status">
        <p>Before you can buy:</p>
        <ul>{t.unmet.map(item => <li key={item}>{item}</li>)}</ul>
      </div> : null}
      {t.canBuy && !t.fundsReady ? <WalletDialogButton className="pp-link mt-inline">Check SOL and test USDC balances</WalletDialogButton> : null}
      {t.error ? <p className="mt-msg" role="alert">{t.error}</p> : null}
      <p className="assure">{t.canBuy ? t.session?.kind === "guest"
        ? `One approval buys ${allOf(row.outcomeLabels.length)}. Each buy is its own transaction with a fresh price and its own minimum; if one does not go through, the run stops and you choose what happens next.`
        : "Buying records your basket first. Then your wallet asks you to approve each buy, with a fresh price shown before it moves funds." : t.permissionPhase === "ready" ? "You can read this quote. Buying is turned off for this market right now." : "Checking whether buying is available…"}</p>
      {t.session.kind !== "guest" ? <p className="mt-fine">Basket records for {t.session.walletName ?? "this wallet"} are kept for this browser.</p> : null}
    </>}

    <p className="mt-terms">
      <TermHint term="Minimum profit">{glossary.protectedSurplus}</TermHint>
      <TermHint term="Minimum payout">{glossary.minimumPayout}</TermHint>
      <TermHint term="Up to">{glossary.optimisticSurplus}</TermHint>
      <TermHint term="Basket">{glossary.basket}</TermHint>
    </p>
    <p className="mt-fine">Devnet test USDC. Protocol fees are included in these figures. SOL network fees and account rent are separate and shown before you approve.</p>
    <details>
      <summary>How buying works</summary>
      <ul>
        <li>The buys are sent one after another. Each one is confirmed before the next is priced.</li>
        <li>A Guest wallet makes every buy with one approval. A connected wallet approves each buy in turn.</li>
        <li>Each buy has a price limit. If the price moves past it, that buy does not go through and the basket is incomplete.</li>
        <li>An incomplete basket can lose money. You then choose to finish it or sell back what you hold, and see the result of each first.</li>
      </ul>
    </details>
    <AlertMeButton className="pp-link mt-inline" budget={String(budget)}>Alert me at this amount</AlertMeButton>
  </>;
}

/** The wider reading of the same quote: what each result pays, what a part-bought basket risks, and other amounts. */
export function BasketDetails({ ticket: t }: { ticket: BuyTicketState }) {
  const { row, scenario, quote, budget, strategy } = t;
  if (t.run || !row || !t.canSize || !quote || !scenario) return null;
  const word = strategy.toUpperCase();
  const estimate = scenario.status === "estimate" && scenario.allocations ? scenario : null;
  const allocations = estimate?.allocations ?? null;
  const exact = allocations !== null && supportedOutcomeCount(row.legAddresses.length) && new Set(row.legAddresses).size === row.legAddresses.length && allocations.length === row.legAddresses.length &&
    allocations.every(leg => /^\d+$/.test(leg.inputMicro) && /^\d+$/.test(leg.minimumOutputMicro));
  const normal = exact && allocations ? calculateStrategyPayouts(allocations.map((leg, index) => ({
    market: row.legAddresses[index]!,
    yesTokens: strategy === "yes" ? BigInt(leg.minimumOutputMicro) : null,
    noTokens: strategy === "no" ? BigInt(leg.minimumOutputMicro) : null,
  })), strategy) : null;
  const everyPartial = exact && allocations ? minimumFillExposure(allocations.map((leg, index) => ({ ...leg, market: row.legAddresses[index]! })), strategy) : [];
  // One example per buy would be seven tables on an eight-outcome market: show the first buy alone and all but the last.
  const partial = everyPartial.flatMap((exposure, index) => index === 0 || index === everyPartial.length - 1 ? [{ exposure, bought: index + 1 }] : []);
  const best = quote.bestTestedBudgetMicro;
  const largest = quote.largestPositiveTestedBudgetMicro ?? null;
  const anyEstimate = t.benchmarks.some(item => item.status === "estimate");
  return <>
    {estimate && allocations ? <section className="card panel" aria-labelledby="mt-pays-title">
      <div className="panel-head"><h3 id="mt-pays-title">What this basket pays</h3><span className="chip side">{word} · {usdMicro(scenario.inputMicro ?? budget.toString())}</span></div>
      {normal ? <div className="scen" role="list" aria-label="Payout for each result, if every buy fills at its minimum">
        {normal.outcomes.map((outcome, index) => <div key={outcome.winningMarket} role="listitem" className={outcomeClass(index)}>
          <i className="dot" /><span>If <b>{row.outcomeLabels[index]}</b> wins</span><b className="num">{usdMicro(outcome.estimatedPayoutMicro, true) ?? "Unavailable"}</b>
        </div>)}
        <div role="listitem"><i /><span>If the market is <b>cancelled</b></span><b className="num">{scenario.cancellationPayoutMicro == null ? "Unavailable" : usdMicro(scenario.cancellationPayoutMicro, true)}</b></div>
      </div> : null}
      <p className="mt-fine">These use each buy&apos;s minimum fill and this market&apos;s resolution rules. Cancellation rules: {row.review.cancellationRules}</p>
      {partial.length > 0 ? <div className="mt-partial">
        <h4>If fewer than {countWord(row.outcomeLabels.length)} buys go through</h4>
        <p className="mt-note">A part-bought basket is not protected: the result depends on which outcome wins. These examples use the minimum quoted fills and normal resolution.</p>
        <div className="mt-partial-grid">
          {partial.map(({ exposure, bought }) => <ExposureTable key={bought} title={bought === 1 ? "After the first buy only" : `After ${countWord(bought)} buys`} labels={row.outcomeLabels} exposure={exposure} />)}
        </div>
      </div> : null}
      <details className="mt-more">
        <summary>Every figure on this quote</summary>
        <div className="mt-scroll">
          <table className="mt-table">
            <thead><tr><th scope="col">Buy</th><th scope="col">Spend</th><th scope="col">Fee, included</th><th scope="col">Expected shares</th><th scope="col">Minimum shares</th></tr></thead>
            <tbody>{allocations.map((leg, index) => <tr key={index}>
              <th scope="row">{word} {row.outcomeLabels[index] ?? `Outcome ${index + 1}`}</th>
              <td>{usdMicro(leg.inputMicro, true)}</td><td>{usdMicro(leg.feeMicro, true)}</td>
              <td>{shares(leg.expectedOutputMicro) ?? "—"}</td><td>{shares(leg.minimumOutputMicro) ?? "—"}</td>
            </tr>)}</tbody>
          </table>
        </div>
        <p className="mt-fine">Price limit {DEFAULT_SLIPPAGE_BPS} bps on each buy. Cancellation payout {scenario.cancellationPayoutMicro == null ? "unavailable" : usdMicro(scenario.cancellationPayoutMicro, true)}.</p>
      </details>
    </section> : null}

    <section className="card panel" aria-labelledby="mt-sizes-title">
      <div className="panel-head"><h3 id="mt-sizes-title">Other amounts, same prices</h3><span className="chip">{word} basket</span></div>
      <div className="facts mt-facts-two">
        <div><span>Best minimum profit tested</span><b className="num">{best ? `${signedUsdMicro(t.benchmarks.find(item => item.budgetMicro === best)?.protectedSurplusMicro) ?? "—"} at ${usdMicro(best)}` : anyEstimate ? "None at tested amounts" : "Unavailable"}</b></div>
        <div><span>Largest profitable amount tested</span><b className="num">{largest ? usdMicro(largest) : anyEstimate ? "None at tested amounts" : "Unavailable"}</b></div>
      </div>
      <div className="mt-scroll">
        <table className="mt-table">
          <thead><tr><th scope="col">Amount</th><th scope="col">Minimum payout</th><th scope="col">Minimum profit</th><th scope="col">Up to</th><th scope="col"><span className="sr-only">Quote status</span></th></tr></thead>
          <tbody>{t.benchmarks.map(item => {
            const selected = item.budgetMicro === budget.toString();
            const known = item.status === "estimate";
            return <tr key={item.budgetMicro} aria-current={selected ? "true" : undefined}>
              <th scope="row"><button type="button" className="mt-pick" aria-pressed={selected} onClick={() => t.select(BigInt(item.budgetMicro), strategy)}>{usdMicro(item.budgetMicro)}{selected ? <span className="chip">Selected</span> : null}</button></th>
              <td>{known ? usdMicro(item.protectedPayoutMicro, true) : "Unavailable"}</td>
              <td className={known && positiveMicro(item.protectedSurplusMicro) ? "profit" : undefined}>{known ? signedUsdMicro(item.protectedSurplusMicro, true) : "Unavailable"}</td>
              <td>{known ? signedUsdMicro(item.optimisticSurplusMicro, true) : "Unavailable"}</td>
              <td className="mt-quiet">{item.optimizationNote ? <span title={item.optimizationNote}>Partial search</span> : known ? "Quoted" : quoteReasonLabel(item.reason)}</td>
            </tr>;
          })}</tbody>
        </table>
      </div>
      {t.otherSide ? <div className="mt-sides" aria-label="YES and NO at this amount">
        {[scenario, t.otherSide].map(side => <div key={side.strategy}>
          <span>{sideName(side.strategy)} at {usdMicro(budget)}</span>
          <b className="num">{side.status === "estimate" ? `Minimum profit ${signedUsdMicro(side.protectedSurplusMicro) ?? "—"}` : side.reason ? quoteReasonLabel(side.reason) : "Estimate unavailable"}</b>
        </div>)}
      </div> : null}
      <p className="mt-fine">Each row is its own quote from the same market snapshot. Minimum payout assumes every buy meets its minimum fill and the market resolves normally. Minimum profit is minimum payout less exact spend. &ldquo;Up to&rdquo; is a more favourable estimate; it never ranks or qualifies a basket.</p>
    </section>
  </>;
}

/** Phones keep one line of the ticket in reach; tapping it brings the ticket into view. */
export function MobileBuyBar({ ticket: t }: { ticket: BuyTicketState }) {
  const open = () => {
    document.getElementById("ticket")?.scrollIntoView({ behavior: "smooth", block: "start" });
    document.getElementById("mt-amount")?.focus({ preventScroll: true });
  };
  if (!t.row || !t.canSize) return null;
  const known = t.scenario?.status === "estimate";
  const figure = known ? signedUsdMicro(t.scenario?.protectedSurplusMicro) : null;
  return (
    <div className="mobile-buy">
      {t.run ? <div><span>{sideName(t.run.strategy)}</span><b className="fig">{t.runComplete ? "Bought" : "Buying…"}</b></div>
        : <div><span>{sideName(t.strategy)} · minimum profit</span><b className={`fig ${known && t.hasPositiveEstimate ? "profit" : known ? "loss" : ""}`}>{figure ?? "—"}</b></div>}
      <button type="button" className="btn btn-primary" onClick={open}>{t.run ? (t.runComplete ? "See basket" : "Continue") : "Buy basket"}</button>
    </div>
  );
}
