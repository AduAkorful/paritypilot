"use client";

import { allOf, countWord } from "@/lib/outcomes";
import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";
import { AUTOMATIC_BASKET_LIMIT_MICRO, MAX_BUDGET_MICRO, type OutcomeRoute, type OutcomeRouteView, type ScannerMarket } from "@paritypilot/domain";
import { outcomeClass } from "@/components/parity-bar";
import { LimitOrderForm } from "@/components/limit-order-form";
import { WalletDialogButton } from "@/components/wallet-dialog";
import { useActionScope } from "@/lib/action-scope";
import { backendUrl } from "@/lib/backend";
import { listenForMarketChanges } from "@/lib/live-events";
import { useLiveWallet } from "@/lib/live-session";
import { useLoad, usePollingLoad } from "@/lib/load";
import { usdMicro } from "@/lib/money";
import { centsLabel } from "@/lib/outcome";
import { useClockMs, useQuoteClock } from "@/lib/quote-clock";
import { budgetInputText, budgetMessage, readBudget } from "@/lib/rows";
import { readOutcomeQuotes } from "@/scanner/client";
import { trackManualBasket } from "@/wallet/basket-client";
import { mandateStore } from "@/wallet/basket-mandate";
import { readMarketAvailability } from "@/wallet/market-availability";

const loadBasketRun = () => import("@/components/basket-run");
const BasketRun = dynamic(() => loadBasketRun().then(module => module.BasketRun), {
  ssr: false,
  loading: () => <div className="skel" role="status" aria-label="Loading the buying steps"><i /><i style={{ height: 64 }} /><i /></div>,
});

type Available = Extract<OutcomeRouteView, { available: true }>;
type Recorded = { id: string; wallet: string; route: OutcomeRoute };

const QUICK_MICRO = [2_000_000n, 5_000_000n, 10_000_000n] as const;
const DEFAULT_AT_RISK_MICRO = 5_000_000n;
const shortUsd = (value: bigint) => (usdMicro(value) ?? "").replace(/\.00$/, "");
/** The cards compare at a glance, so they round to the cent; the exact amounts are in the summary below them. */
const cents = (value: string) => usdMicro(((BigInt(value) + 5_000n) / 10_000n) * 10_000n);
const usable = (route: OutcomeRouteView | undefined): route is Available => route?.available === true;

function requestId(wallet: string, group: string, memo: string): { key: string; id: string } {
  const key = `paritypilot.outcome-request.${wallet}.${group}.${memo}`;
  const existing = sessionStorage.getItem(key);
  if (existing && /^[0-9a-f-]{36}$/i.test(existing)) return { key, id: existing };
  const id = crypto.randomUUID();
  sessionStorage.setItem(key, id);
  return { key, id };
}

/**
 * Backing one outcome: buy YES on it, or buy NO on every other outcome so the payout is the same whichever of them
 * loses. Both are priced for the same amount at risk and the cheaper one is chosen unless the trader picks.
 */
export function OutcomeTicket({ row, target, onClose }: { row: ScannerMarket; target: number; onClose: () => void }) {
  const group = row.groupAddress;
  const configured = backendUrl();
  const beginAction = useActionScope();
  const { wallet, matches } = useLiveWallet();
  const session = wallet.session;
  const [amount, setAmount] = useState(DEFAULT_AT_RISK_MICRO);
  const [draft, setDraft] = useState<string | null>(null);
  const [reason, setReason] = useState<string | null>(null);
  const [picked, setPicked] = useState<OutcomeRoute | null>(null);
  const [mode, setMode] = useState<"now" | "limit">("now");
  const [cancelAccepted, setCancelAccepted] = useState(false);
  const [separateAccepted, setSeparateAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recorded, setRecorded] = useState<Recorded | null>(null);
  const [done, setDone] = useState(false);
  const [nonce, setNonce] = useState(0);
  const timer = useRef<number | null>(null);
  useEffect(() => () => { if (timer.current !== null) window.clearTimeout(timer.current); }, []);
  const connected = session !== null;
  useEffect(() => { if (connected) loadBasketRun().catch(() => { /* Retried when the steps are shown. */ }); }, [connected]);
  // A different outcome is a different position: nothing chosen or acknowledged carries over.
  const [seenTarget, setSeenTarget] = useState(target);
  if (seenTarget !== target) {
    setSeenTarget(target);
    setPicked(null);
    setCancelAccepted(false);
    setError(null);
  }

  const quotes = usePollingLoad(configured.ok ? `${group}:${amount}` : null, signal => {
    if (!configured.ok) return Promise.reject(new Error(configured.reason));
    return readOutcomeQuotes({ backend: configured.origin, group, amountMicro: amount, signal });
  }, nonce, 15_000);
  useEffect(() => listenForMarketChanges(() => setNonce(value => value + 1), group), [group]);
  const permission = useLoad(configured.ok ? group : null, async signal => {
    if (!configured.ok) return false;
    return (await readMarketAvailability(configured.origin, group, signal)).buy.enabled;
  });
  const canBuy = permission.phase === "ready" && permission.data;
  const expired = useQuoteClock(quotes.data?.validUntilUnix ?? null);
  const now = useClockMs();

  const labels = row.outcomeLabels.map((label, index) => label ?? `Outcome ${index + 1}`);
  const label = labels[target]!;
  const others = labels.filter((_, index) => index !== target);
  const choice = quotes.data?.outcomes[target] ?? null;
  const routes = { direct: choice?.direct, indirect: choice?.indirect } as Record<OutcomeRoute, OutcomeRouteView | undefined>;
  const selected: OutcomeRoute | null = picked && usable(routes[picked]) ? picked
    : choice?.cheaper ?? (usable(routes.direct) ? "direct" : usable(routes.indirect) ? "indirect" : null);
  const route = selected && usable(routes[selected]) ? routes[selected] : null;
  const riskVersion = row.review.resolutionModel === "exactly_one_yes_all_no_on_cancellation" ? row.decisionVersion : undefined;
  const limit = row.reviewedBy === "automatic" ? AUTOMATIC_BASKET_LIMIT_MICRO : MAX_BUDGET_MICRO;
  const open = row.approvalStatus === "approved" && row.integrityOk && row.lifecycle === "active";

  const apply = (micro: bigint) => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    setReason(null);
    setDraft(null);
    setAmount(micro);
  };
  const commit = (text: string) => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    const parsed = readBudget(text);
    if (!parsed.ok) { setReason(budgetMessage(parsed.reason)); return; }
    if (parsed.micro < 10_000n) { setReason("Enter at least $0.01."); return; }
    apply(parsed.micro);
  };
  const type = (text: string) => {
    setDraft(text);
    setReason(null);
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => commit(text), 700);
  };

  const spend = route ? BigInt(route.spendMicro) : 0n;
  const fundsReady = (wallet.balances?.solLamports ?? 0n) > 0n && (wallet.balances?.musdcMicro ?? 0n) >= spend;
  const needsCancel = selected === "direct";
  // The indirect way is one buy per other outcome; with two outcomes that is a single buy.
  const indirectBuys = labels.length - 1;
  const needsSeparate = selected === "indirect" && indirectBuys > 1;
  const unmet: string[] = [];
  if (!canBuy) unmet.push(permission.phase === "ready" ? "Buying is turned off for this market right now." : permission.phase === "error" ? "Buying availability could not be checked. Refresh to try again." : "Checking whether buying is available…");
  if (!route) unmet.push(!quotes.data ? "Waiting for current prices." : "Neither way of backing this outcome can be priced at this amount.");
  else if (expired) unmet.push("The prices expired. Fresh ones are on their way.");
  if (session && !wallet.balances) unmet.push(wallet.balanceError ? "Your Devnet balances could not be read. Open the wallet to retry." : "Reading your Devnet balances…");
  else if (session && wallet.balances && route) {
    if (wallet.balances.solLamports <= 0n) unmet.push("Add Devnet SOL to pay network fees.");
    if ((wallet.balances.musdcMicro ?? 0n) < spend) unmet.push(`Add test USDC: this needs ${usdMicro(spend)} and the wallet holds ${usdMicro(wallet.balances.musdcMicro ?? 0n)}.`);
  }
  if (needsCancel && riskVersion === undefined) unmet.push("Buying YES needs a current market review that confirms the cancellation rules.");
  else if (needsCancel && !cancelAccepted) unmet.push("Confirm that a cancelled market pays this YES holding nothing.");
  if (needsSeparate && !separateAccepted) unmet.push(`Confirm that the ${countWord(indirectBuys)} buys run as separate trades.`);
  const canRecord = session !== null && open && route !== null && unmet.length === 0 && fundsReady && !busy;

  const record = async () => {
    if (!canRecord || !route || !selected || !configured.ok || !session) return;
    setBusy(true);
    setError(null);
    const signal = beginAction();
    const { publicKey, kind } = session;
    try {
      const strategy = selected === "direct" ? "yes" as const : "no" as const;
      const memo = `${target}:${selected}:${route.spendMicro}:${route.winPayoutMicro}`;
      const request = requestId(publicKey, group, memo);
      const created = await trackManualBasket({
        backend: configured.origin, wallet: publicKey, signal,
        isCurrent: matches(publicKey, kind), browser: kind !== "guest", sign: wallet.signBasketMessage,
      }, {
        requestId: request.id, groupAddress: group, budgetMicro: BigInt(route.spendMicro), acknowledgeManualRisk: true,
        strategy, yesRiskReviewVersion: strategy === "yes" ? riskVersion : undefined,
        targetLeg: target, minWinPayoutMicro: BigInt(route.winPayoutMicro),
      });
      sessionStorage.removeItem(request.key);
      // A wallet that signs inside the page turns this click into the one approval for every buy in the position.
      if (kind === "guest") mandateStore.grant(created.id, publicKey, route.spendMicro);
      setDone(false);
      setRecorded({ id: created.id, wallet: publicKey, route: selected });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The position was not recorded.");
    }
    setBusy(false);
  };

  const run = recorded && session?.publicKey === recorded.wallet ? recorded : null;
  if (run) {
    return (
      <aside className="card ticket mt-ticket" id="ticket" aria-label={`Back ${label}`}>
        <h3>{done ? `Backing ${label}` : `Buying your position on ${label}`} {done ? <span className="chip good">Bought</span> : null}</h3>
        <div className="mt-run"><BasketRun id={run.id} variant="ticket" market={row} onComplete={() => setDone(true)} /></div>
        {done ? <button type="button" className="btn btn-ghost mt-wide" onClick={() => { setRecorded(null); setDone(false); onClose(); }}>Back to the basket ticket</button>
          : <p className="assure">Keep this tab open while {run.route === "indirect" ? "the buys run" : "the buy runs"}. If one stops, you choose what happens next.</p>}
      </aside>
    );
  }

  const seconds = quotes.data && !expired && now > 0 ? Math.max(0, Math.ceil((quotes.data.validUntilUnix * 1000 - now) / 1000)) : null;
  const balance = session ? (wallet.balances ? `Balance ${usdMicro(wallet.balances.musdcMicro ?? 0n)}` : wallet.balanceError ? "Balance unavailable" : "Reading balance…") : "Wallet not connected";
  const compared = choice ? BigInt(choice.comparedAtRiskMicro) : null;
  const limited = compared !== null && compared < amount;
  const advantage = choice?.cheaper && choice.advantageMicro && BigInt(choice.advantageMicro) > 0n ? usdMicro(choice.advantageMicro) : null;
  const routeName = (key: OutcomeRoute) => key === "direct" ? `YES ${label}` : `NO ${others.join(" + NO ")}`;

  return (
    <aside className="card ticket mt-ticket ot" id="ticket" aria-label={`Back ${label}`}>
      <button type="button" className="pp-link ot-back" onClick={onClose}>← Basket ticket</button>
      <h3 className={outcomeClass(target)}><i className="dot" />Back {label}</h3>
      <p className="mt-fine">Two ways to be paid if {label} wins. Both are priced for the same amount at risk, after fees and the price your own buy moves.</p>

      <div className="amount">
        <label htmlFor="ot-amount"><span>Amount at risk</span><span>{balance}</span></label>
        <div className="amount-row">
          <span aria-hidden="true">$</span>
          <input id="ot-amount" inputMode="decimal" autoComplete="off" placeholder="0.00" aria-label="Amount at risk, in dollars of test USDC" aria-invalid={reason ? true : undefined}
            value={draft ?? budgetInputText(amount)} disabled={busy}
            onChange={event => type(event.target.value)}
            onBlur={event => { if (draft !== null) commit(event.target.value); }}
            onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); commit(event.currentTarget.value); } }} />
        </div>
        <div className="quick" role="group" aria-label="Quick amounts">
          {QUICK_MICRO.map(value => <button key={value.toString()} type="button" aria-pressed={amount === value} disabled={busy} onClick={() => apply(value)}>{shortUsd(value)}</button>)}
        </div>
      </div>
      <p className="mt-fine">{reason ?? `What you lose if ${label} does not win and the market resolves normally.`}</p>

      {!open ? <p className="mt-note" role="status">Nothing can be bought on this market right now.</p> : null}
      <div className="ot-routes" role="radiogroup" aria-label={`How to back ${label}`}>
        {(["direct", "indirect"] as const).map(key => {
          const view = routes[key];
          const cheaper = choice?.cheaper === key;
          return (
            <button key={key} type="button" role="radio" aria-checked={selected === key} className="ot-route" disabled={busy || !usable(view)} onClick={() => setPicked(key)}>
              <span className="ot-route-head"><b>{key === "direct" ? "Buy YES" : indirectBuys === 1 ? "Buy NO on the other" : "Buy NO on the others"}</b>{cheaper ? <span className="chip good">Cheaper</span> : null}</span>
              <small>{routeName(key)}</small>
              {usable(view) ? <>
                <b className="fig ot-price">{centsLabel(view.effectivePricePpm) ?? "—"}</b>
                <small>per $1 extra if {label} wins</small>
                <dl>
                  <div><dt>Pay now</dt><dd className="num">{cents(view.spendMicro)}</dd></div>
                  <div><dt>If {label} wins</dt><dd className="num">{cents(view.winPayoutMicro)}</dd></div>
                  <div><dt>{indirectBuys === 1 ? "If the other wins" : "If another wins"}</dt><dd className="num">{cents(view.otherwisePayoutMicro)}</dd></div>
                  <div><dt>If cancelled</dt><dd className="num">{cents(view.allNoPayoutMicro)}</dd></div>
                </dl>
              </> : <small className="ot-off">{!quotes.data ? (quotes.error ?? "Getting prices…") : view && !view.available ? view.reason : "Unavailable"}</small>}
            </button>
          );
        })}
      </div>
      {advantage && choice?.cheaper ? <p className="ot-why" role="status">
        {choice.cheaper === "indirect" ? (indirectBuys === 1 ? "Buying NO on the other" : "Buying NO on the others") : "Buying YES"} pays <b className="num">{cents(choice.advantageMicro!)}</b> more if {label} wins, for the same {usdMicro(choice.comparedAtRiskMicro)} at risk.
      </p> : null}
      {limited ? <p className="mt-fine">This market takes at most {usdMicro(limit)} per position, so both ways are compared at {usdMicro(compared!)} at risk.</p> : null}

      <div className="sidepick lo-mode" role="group" aria-label="When to buy">
        <button type="button" aria-pressed={mode === "now"} disabled={busy} onClick={() => setMode("now")}><b>Buy now</b><span>At the current price</span></button>
        <button type="button" aria-pressed={mode === "limit"} disabled={busy} onClick={() => setMode("limit")}><b>Limit order</b><span>When the price drops</span></button>
      </div>
      {mode === "limit" ? <LimitOrderForm group={group} marketName={row.name} endUnix={row.endUnix} leg={target} label={label} outcomes={labels.length} amount={amount}
        choice={choice} comparedMicro={compared} directAllowed={riskVersion !== undefined} creator={row.creator} connected={session !== null}
        guestKey={session?.kind === "guest" && session.connectionState === "connected" ? session.publicKey : null} /> : <>
      {route ? <div className="sums">
        <div><span>You pay now</span><b className="num">{usdMicro(route.spendMicro)}</b></div>
        <div><span>If {label} wins, at least</span><b className="num">{usdMicro(route.winPayoutMicro)}</b></div>
        <div><span>{indirectBuys === 1 ? "If the other outcome wins, at least" : "If another outcome wins, at least"}</span><b className="num">{usdMicro(route.otherwisePayoutMicro)}</b></div>
        <div><span>If the market is cancelled</span><b className="num">{usdMicro(route.allNoPayoutMicro)}</b></div>
        <div className="key"><span>Profit if {label} wins<small>At risk if it does not: {usdMicro(route.atRiskMicro)}</small></span><b className="fig">+{usdMicro(route.winProfitMicro)}</b></div>
      </div> : null}
      <p className="mt-quote" role="status">
        <span>{expired ? "Updating prices…" : seconds !== null ? <>Prices good for <span className="num">{seconds}s</span></> : quotes.loading ? "Getting prices…" : quotes.error ?? "Live prices"}</span>
        <button type="button" className="pp-link" onClick={() => setNonce(value => value + 1)}>Refresh</button>
      </p>
      {selected === "indirect" && route ? <p className="mt-note">This ties up {usdMicro(route.spendMicro)} until the market settles, and {usdMicro(route.otherwisePayoutMicro)} of it comes back whichever outcome wins.</p> : null}

      {!session ? <>
        <WalletDialogButton className="btn btn-buy" next={`/market/${group}`}>Connect wallet to buy</WalletDialogButton>
        <p className="assure">Looking is free. You only connect to buy. Devnet test funds only.</p>
      </> : <>
        {needsCancel ? <label className="mt-ack warn">
          <input type="checkbox" disabled={riskVersion === undefined || busy} checked={cancelAccepted} onChange={event => setCancelAccepted(event.target.checked)} />
          <span>If this market is cancelled, YES {label} pays {usdMicro(0n)}. I understand I can lose everything I spend.</span>
        </label> : null}
        {needsSeparate ? <label className="mt-ack">
          <input type="checkbox" disabled={busy} checked={separateAccepted} onChange={event => setSeparateAccepted(event.target.checked)} />
          <span>I understand the {countWord(indirectBuys)} buys run as separate trades. If one does not go through, I hold only some of them and my payout depends on which other outcome wins.</span>
        </label> : null}
        <button type="button" className="btn btn-buy mt-buy" disabled={!canRecord} onClick={() => void record()}>
          {busy ? "Recording position…" : route ? `Back ${label} · ${usdMicro(route.spendMicro)}` : `Back ${label}`}
        </button>
        {!canRecord && !busy && unmet.length ? <div className="mt-checks" role="status"><p>Before you can buy:</p><ul>{unmet.map(item => <li key={item}>{item}</li>)}</ul></div> : null}
        {error ? <p className="mt-msg" role="alert">{error}</p> : null}
        <p className="assure">{session.kind === "guest" ? (needsSeparate ? `One approval buys ${allOf(indirectBuys)}. Each buy is its own transaction with a fresh price and its own minimum.` : "One approval, one transaction, with a fresh price and a minimum before funds move.")
          : "Buying records your position first. Then your wallet asks you to approve each buy, with a fresh price shown before it moves funds."} Devnet test funds only.</p>
      </>}
      </>}
    </aside>
  );
}
