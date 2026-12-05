"use client";

import Link from "next/link";
import { useCallback, useState } from "react";
import type { ScannerMarket, TrackedBasketInspection } from "@paritypilot/domain";
import { RecordedBasketExposure } from "@/components/basket-exposure";
import { SellBackPanel, sellBlockedReason, useBasketRecovery } from "@/components/basket-recovery";
import { BasketExitPanel, BasketRunPanel, basketLabels, legStatusWords, sideWord, useBasketRun, useTrackedBasket } from "@/components/basket-run";
import { Rail, outcomeClass, type RailStep } from "@/components/parity-bar";
import { CLAIM_DISCLOSURE, LegClaim } from "@/components/settle-view";
import { Shell } from "@/components/shell";
import { WalletDialogButton } from "@/components/wallet-dialog";
import { backendUrl } from "@/lib/backend";
import { useLoad } from "@/lib/load";
import { shares, signedUsdMicro, sol, surplusTone, usdMicro } from "@/lib/money";
import { formatUtcShortDateTime } from "@/lib/time";
import { readScannerMarket } from "@/scanner/client";

type Choice = "finish" | "sell" | "keep";
type Leg = 0 | 1 | 2;

const toneClass = (value: string | null | undefined) => {
  const tone = surplusTone(value);
  return tone === "text-surplus" ? "profit" : tone === "text-short" ? "loss" : "";
};

// Guidance strings the server sends that the page already says in plainer words. Anything else is shown as sent.
const KNOWN_GUIDANCE = [
  "Reconcile the recorded atomic signature before approving another trade.",
  "The previous attempt failed. Review current exposure before creating a new basket.",
  "Reconcile the recorded signature before approving another leg.",
  "Review current exposure before authorizing another leg.",
  "No leg has settled yet.",
];

function extraGuidance(text: string): string | null {
  if (!text || KNOWN_GUIDANCE.includes(text)) return null;
  if (text.startsWith("Reconcile the prior failure")) return "An earlier attempt on this market failed and has not been checked yet. Check its status before starting another basket here.";
  return text;
}

export function BasketView({ id }: { id: string }) {
  const [nonce, setNonce] = useState(0);
  const refresh = useCallback(() => setNonce(value => value + 1), []);
  const configured = backendUrl();
  const opened = useTrackedBasket(id, nonce);
  const inspection = opened.state.phase === "ready" ? opened.state.data : null;
  const group = inspection?.groupAddress ?? null;
  const names = useLoad(configured.ok && group ? group : null, signal => {
    if (!configured.ok || !group) return Promise.reject(new Error("Market names are unavailable."));
    return readScannerMarket({ backend: configured.origin, group, signal });
  });
  // Old recovery links land here with #sell-back; open that option first.
  const [choice, setChoice] = useState<Choice | null>(() => typeof window !== "undefined" && window.location.hash === "#sell-back" ? "sell" : null);
  return (
    <Shell current="Basket">
      <Link className="crumb" href="/positions">← Portfolio</Link>
      {opened.gate ? (
        <div className="card empty">
          <h3>Open your basket</h3>
          <p role="status">{opened.gate === "no_wallet" ? "Connect the wallet that recorded this basket. Baskets are private to the wallet that bought them." : opened.message}</p>
          {opened.gate === "no_wallet" || opened.gate === "wrong_network" ? <WalletDialogButton className="btn btn-primary">{opened.gate === "wrong_network" ? "Switch to Devnet" : "Connect wallet"}</WalletDialogButton> : null}
        </div>
      ) : null}
      {!opened.gate && (opened.state.phase === "loading" || opened.state.phase === "idle") ? (
        <div className="bx-loading" aria-busy="true">
          <div className="skel"><i style={{ height: 44, maxWidth: 520 }} /><i style={{ maxWidth: 320 }} /><i style={{ height: 120, marginTop: 24, borderRadius: 16 }} /><i style={{ height: 180, borderRadius: 16 }} /></div>
          <p className="sr-only" role="status">Reading the basket.</p>
        </div>
      ) : null}
      {opened.state.phase === "error" ? (
        <div className="card empty">
          <h3>This basket could not be opened</h3>
          <p role="alert">{opened.state.message} A basket opens only for the wallet that recorded it.</p>
          <div className="bx-row">
            <WalletDialogButton className="btn btn-primary">Switch wallet</WalletDialogButton>
            <Link className="btn btn-ghost" href="/positions">Open portfolio</Link>
          </div>
        </div>
      ) : null}
      {inspection ? (
        <BasketBody
          key={`${inspection.wallet}:${inspection.id}:${inspection.version}`}
          inspection={inspection}
          market={names.phase === "ready" ? names.data : null}
          marketError={names.phase === "error"}
          stale={opened.state.phase === "ready" && !!opened.state.refreshError}
          choice={choice} onChoice={setChoice} onChange={refresh}
        />
      ) : null}
    </Shell>
  );
}

function BasketBody({ inspection, market, marketError, stale, choice, onChoice, onChange }: {
  inspection: TrackedBasketInspection; market: ScannerMarket | null; marketError: boolean; stale: boolean;
  choice: Choice | null; onChoice: (choice: Choice) => void; onChange: () => void;
}) {
  const run = useBasketRun({ inspection, market, onChange });
  const recovery = useBasketRecovery({ inspection, onChange });
  const labels = basketLabels(market);
  const side = sideWord(inspection.strategy);
  const legs = inspection.basket.legs;
  const bought = legs.filter(leg => leg.status === "reconciled").length;
  const failed = legs.some(leg => leg.status === "failed");
  const target = inspection.targetLeg ?? null;
  const total = legs.filter(leg => leg.status !== "skipped").length;
  const noun = target === null ? "basket" : "position";
  const allWord = total === 3 ? "All three buys are" : total === 2 ? "Both buys are" : "The buy is";
  const locked = run.busy || recovery.busy;
  const { settled, finished } = run;
  const cancelled = run.lifecycle === "cancelled";
  const figuresKnown = !run.positionExpired && !inspection.position.unresolved;
  const exposure = figuresKnown ? inspection.position.exposure : null;
  const quantity = (index: number) => {
    const holding = inspection.position.holdings[index];
    return (inspection.strategy === "yes" ? holding?.yesTokens : holding?.noTokens) ?? null;
  };
  const allPaidOut = bought > 0 && legs.every((_, index) => { const held = quantity(index); return held !== null && BigInt(held.amount) === 0n; });
  const mode = settled ? "settled"
    : run.needsStatusCheck ? "checking"
    : finished ? "holding"
    : inspection.basket.stopped || recovery.sales.length ? "closed"
    : bought === 0 && !failed ? "buying"
    : "decide";

  const closes = market ? formatUtcShortDateTime(market.endUnix) : null;
  const winner = market && market.winningLeg !== null ? labels[market.winningLeg] : null;
  const claimed = inspection.receipts?.claimMicro && BigInt(inspection.receipts.claimMicro) > 0n ? usdMicro(inspection.receipts.claimMicro) : null;
  const steps: RailStep[] = [
    { label: "Bought", note: `${bought} of ${total}`, state: finished ? "done" : settled || mode === "closed" ? "todo" : mode === "buying" ? "now" : "stuck" },
    { label: "Result", note: settled ? (cancelled ? "Cancelled" : winner ? `${winner} won` : "Resolved") : run.lifecycle === "resolution_pending" ? "Trading closed" : closes ? `Closes ${closes}` : undefined, state: settled ? "done" : finished ? "now" : "todo" },
    { label: "Paid", note: claimed ?? undefined, state: settled && bought > 0 ? (allPaidOut ? "done" : "now") : "todo" },
  ];
  const sentence = mode === "settled" ? `${cancelled ? "The market was cancelled." : "The market has resolved."} No more buys or sales can be made.${bought > 0 && !allPaidOut ? ` Collect what this ${noun} pays.` : ""}`
    : mode === "checking" ? "A transaction was sent and is not confirmed yet. Check its status before approving anything else."
    : mode === "holding" ? `${allWord} confirmed. Waiting for the result${closes ? `; trading closes ${closes}` : ""}.`
    : mode === "closed" ? (recovery.sales.length ? `A sale is confirmed, so this ${noun} is closed to further buys.` : `This ${noun} is stopped. No more buys can be made for it.`)
    : mode === "buying" ? (total === 1 ? "Nothing is bought yet." : `Nothing is bought yet. Each of the ${total === 3 ? "three" : "two"} buys needs its own approval.`)
    : failed ? "The last attempt did not go through. Look at what you hold before deciding what to do."
    : target !== null ? `One of the two buys is confirmed. Until both are bought, this does not yet pay the same whichever of the other outcomes loses.`
    : `You hold ${bought} of the 3 outcomes. Until all three are bought, this is not a full basket.`;
  const guidance = extraGuidance(inspection.recovery);

  const receiptFor = (index: number) => [...inspection.attempts].reverse().find(attempt => attempt.leg === index && attempt.kind !== "reduce")?.signature ?? null;
  const signatures = [...new Set(inspection.attempts.map(attempt => attempt.signature))];
  const held = exposure?.remainingCost ? usdMicro(exposure.remainingCost.amount) : null;

  return (
    <div className="bx-page">
      <header className="bx-head">
        <h1 className="title">{market?.name ?? (marketError ? "Basket" : "Reading the market…")}</h1>
        <div className="mk-title">
          <span className="chip side">{target !== null ? `Backing ${labels[target]}` : `${side} basket`}</span>
          {settled ? <span className="chip">Settled</span>
            : finished ? <span className="chip good">{total} of {total} bought</span>
            : inspection.basket.stopped ? <span className="chip">Stopped · {bought} of {total} bought</span>
            : <span className={`chip${mode === "buying" ? "" : " warn"}`}>{bought} of {total} bought</span>}
          <span>{target !== null ? "Paying at most" : "Budget"} {usdMicro(inspection.budgetMicro)}</span>
          <span>Devnet · test funds</span>
        </div>
      </header>
      {stale ? <div className="banner warn" role="status"><b>Update failed</b><span>Retrying. Showing the last loaded basket.</span></div> : null}
      {marketError ? <div className="banner warn" role="status"><b>Market details unavailable</b><span>Outcome names and the result could not be read, so buying is paused on this page. Reload to try again.</span></div> : null}

      <div className="mk">
        <div>
          <div className="card panel bx-first">
            <div className="bigrail"><Rail steps={steps} /></div>
            <p className="bx-sentence" role="status">{sentence}</p>
            {guidance ? <p className="bx-note">{guidance}</p> : null}
          </div>

          <div className="card panel">
            <div className="panel-head"><h3>{finished ? "What you hold" : "What happened"}</h3>{held ? <span className="num muted">Cost of what you hold {held}</span> : null}</div>
            <div className="leglist">
              {legs.map((leg, index) => {
                if (leg.status === "skipped") return null;
                const isNext = index === run.active && !finished;
                const done = leg.status === "reconciled";
                const amount = quantity(index);
                const signature = receiptFor(index);
                const note = done
                  ? (run.positionExpired || !amount ? "Bought. Current holding unavailable" : `Holding ${shares(amount.amount) ?? "—"} ${side} shares`)
                  : `${legStatusWords(leg.status, isNext && mode !== "closed" && !settled)}`;
                return (
                  <div key={leg.address} className={`${outcomeClass(index)}${done ? "" : " miss"}`}>
                    <i className="dot" />
                    <span><b>{side} {labels[index]}</b><small>{note}</small></span>
                    {done ? <span className="num">{run.positionExpired ? "" : usdMicro(inspection.position.holdings[index]?.remainingCost?.amount) ?? ""}</span>
                      : <span className={`chip${leg.status === "ready" || leg.status === "awaiting_signature" ? "" : " warn"}`}>{leg.status === "ready" || leg.status === "awaiting_signature" ? "Not bought" : leg.status === "failed" ? "Failed" : "Pending"}</span>}
                    {signature ? <a className="rcpt" href={`https://explorer.solana.com/tx/${signature}?cluster=devnet`} target="_blank" rel="noreferrer" aria-label={`Transaction for ${side} ${labels[index]} on Solana Explorer`}>Receipt ↗</a> : <span />}
                  </div>
                );
              })}
            </div>
          </div>

          <div className="card panel">
            {settled ? (
              <>
                <div className="panel-head"><h3>How it settled</h3></div>
                <p className="bx-sentence">{run.verifiedYesCancellation
                  ? "The market was cancelled. All three outcomes resolved NO, so the remaining YES holdings pay $0.00."
                  : cancelled ? `The market was cancelled, so its cancellation rules apply. ${market?.review.cancellationRules ?? ""}`
                  : winner && target !== null ? (market?.winningLeg === target
                    ? `${winner} won, the outcome this position backs. ${inspection.strategy === "yes" ? `YES ${winner} pays.` : "Both NO holdings pay."}`
                    : `${winner} won, not ${labels[target]}. ${inspection.strategy === "yes" ? `YES ${labels[target]} pays $0.00.` : `NO ${winner} pays $0.00 and the other NO holding pays.`}`)
                  : winner ? `${winner} won. ${inspection.strategy === "yes" ? `YES ${winner} pays; the other two YES holdings pay $0.00.` : `NO on the other two outcomes pays; NO ${winner} pays $0.00.`}`
                  : "The market has resolved. Each outcome's payout is shown where you collect it."}</p>
              </>
            ) : (
              <RecordedBasketExposure position={inspection.position} labels={labels} cancellation={market?.review.cancellationRules} backing={target !== null ? labels[target] : undefined} />
            )}
          </div>

          {inspection.attempts.length ? (
            <div className="card panel">
              <div className="panel-head"><h3>Receipts</h3><span className="muted bx-small">Confirmed onchain, Solana Devnet</span></div>
              {inspection.receipts ? (
                <dl className="bx-totals">
                  <div><dt>Paid for buys</dt><dd className="num">{inspection.receipts.acquisitionMicro === null ? "Unavailable" : usdMicro(inspection.receipts.acquisitionMicro)}</dd></div>
                  <div><dt>Received from sales</dt><dd className="num">{inspection.receipts.reductionMicro === null ? "Unavailable" : usdMicro(inspection.receipts.reductionMicro)}</dd></div>
                  <div><dt>Received from payouts</dt><dd className="num">{inspection.receipts.claimMicro === null ? "Unavailable" : usdMicro(inspection.receipts.claimMicro)}</dd></div>
                  <div><dt>Result so far on what was sold, paid out or settled at nothing</dt><dd className={`num ${toneClass(inspection.receipts.realizedMicro)}`}>{signedUsdMicro(inspection.receipts.realizedMicro) ?? "Unavailable"}</dd></div>
                  <div><dt>Network fees</dt><dd className="num">{sol(inspection.receipts.feeLamports)} SOL · shared {sol(inspection.receipts.sharedFeeLamports)} SOL</dd></div>
                </dl>
              ) : null}
              <ul className="bx-receipts">
                {signatures.map(signature => {
                  const effects = inspection.attempts.filter(attempt => attempt.signature === signature);
                  const first = effects[0]!;
                  const what = effects.length === 1
                    ? `${first.kind === "reduce" ? "Sale" : "Buy"} · ${side} ${labels[first.leg] ?? `outcome ${first.leg + 1}`}`
                    : `One transaction for ${effects.map(effect => labels[effect.leg] ?? `outcome ${effect.leg + 1}`).join(", ")}`;
                  return (
                    <li key={signature}>
                      <span><b>{what}</b><small>{first.state.replaceAll("_", " ")}{effects.length > 1 && effects.some(effect => effect.state !== first.state) ? ` · ${effects.map(effect => `${labels[effect.leg]} ${effect.state.replaceAll("_", " ")}`).join(", ")}` : ""}</small></span>
                      <a className="rcpt num" href={`https://explorer.solana.com/tx/${signature}?cluster=devnet`} target="_blank" rel="noreferrer" aria-label={`Transaction ${signature} on Solana Explorer`}>{signature.slice(0, 6)}…{signature.slice(-6)} ↗</a>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}
        </div>

        <aside className="card ticket" id="sell-back" aria-label={`What you can do with this ${noun}`}>
          {mode === "settled" ? <SettledAside inspection={inspection} market={market} labels={labels} verifiedYesCancellation={run.verifiedYesCancellation} lifecycle={run.lifecycle} bought={bought} onChange={onChange} /> : null}

          {mode === "checking" ? <>
            <h3>Check the transaction</h3>
            <p className="bx-note bx-gap">Nothing else can be approved until the pending transaction is confirmed or found to have failed.</p>
            <BasketRunPanel run={run} inspection={inspection} labels={labels} variant="page" />
          </> : null}

          {mode === "holding" ? <>
            <h3>Nothing to do yet</h3>
            <HoldingSums inspection={inspection} known={figuresKnown} labels={labels} allNoOnCancellation={market?.review.resolutionModel === "exactly_one_yes_all_no_on_cancellation"} />
            {inspection.strategy === "yes" ? <p className="bx-warn bx-gap">If this market is cancelled, {target !== null ? "this YES holding" : "a YES basket"} pays $0.00.</p> : null}
            <p className="assure bx-left">When the market settles, come back here to collect the payout.</p>
            <details>
              <summary>Need the money back sooner?</summary>
              {target !== null ? <OutcomeSale recovery={recovery} inspection={inspection} labels={labels} locked={locked} />
                : run.canPrepareExit ? <BasketExitPanel run={run} inspection={inspection} labels={labels} />
                : <p className="bx-note bx-gap">{run.capability.phase === "ready" ? "Selling a complete basket in one transaction is not switched on for this wallet type, so there is no early sale to offer here." : "Checking whether an early sale is available…"}</p>}
            </details>
            {run.error ? <p role="alert" className="bx-error bx-gap">{run.error}</p> : null}
          </> : null}

          {mode === "buying" ? <>
            <h3>Buy this {noun} <span className="chip">0 of {total}</span></h3>
            <BasketRunPanel run={run} inspection={inspection} labels={labels} variant="page" />
            <details>
              <summary>Changed your mind?</summary>
              <StopControl onStop={() => void recovery.stop()} disabled={locked} error={recovery.error} />
            </details>
          </> : null}

          {mode === "closed" ? <>
            <h3>Closed to new buys</h3>
            {recovery.sellable ? <SellBackPanel recovery={recovery} inspection={inspection} labels={labels} locked={locked} />
              : <p className="bx-note bx-gap">{bought === 0 ? "Nothing was bought, so there is nothing to sell or collect." : `There is nothing left to sell from this ${noun}.`}</p>}
            <Link className="btn btn-ghost bx-wide bx-gap" href="/positions">Back to portfolio</Link>
          </> : null}

          {mode === "decide" ? <Decision run={run} recovery={recovery} inspection={inspection} labels={labels} exposure={exposure} closes={closes} choice={choice} onChoice={onChoice} locked={locked} /> : null}

          <WalletDialogButton className="bx-quiet bx-switch">Switch wallet</WalletDialogButton>
        </aside>
      </div>
    </div>
  );
}

/** An outcome position is sold back one holding at a time, so the same panel a part-bought basket uses applies. */
function OutcomeSale({ recovery, inspection, labels, locked }: {
  recovery: ReturnType<typeof useBasketRecovery>; inspection: TrackedBasketInspection; labels: string[]; locked: boolean;
}) {
  const blocked = sellBlockedReason(recovery);
  return <>
    <p className="bx-note bx-gap">Selling is done one holding at a time at the market&rsquo;s current price, and the price can be worse than what you paid. Selling closes this position to further buys.</p>
    {blocked ? <p className="bx-note bx-gap">{blocked}</p> : <SellBackPanel recovery={recovery} inspection={inspection} labels={labels} locked={locked} />}
  </>;
}

function HoldingSums({ inspection, known, labels, allNoOnCancellation }: { inspection: TrackedBasketInspection; known: boolean; labels: string[]; allNoOnCancellation: boolean }) {
  const exposure = known ? inspection.position.exposure : null;
  const paid = usdMicro(inspection.receipts?.acquisitionMicro) ?? usdMicro(exposure?.remainingCost?.amount);
  const minimum = exposure?.worstEstimatedPayout?.amount ?? null;
  const cost = exposure?.remainingCost?.amount ?? null;
  const target = inspection.targetLeg ?? null;
  if (target !== null) {
    // Display only: every input is an exact micro-unit amount from confirmed holdings.
    const wins = exposure?.outcomes[target]?.estimatedPayout?.amount ?? null;
    const gain = wins !== null && cost !== null ? (BigInt(wins) - BigInt(cost)).toString() : null;
    // A cancelled market settles every outcome NO, so each NO share pays and each YES share does not.
    const cancelled = !known || !allNoOnCancellation ? null : inspection.strategy === "yes" ? "0"
      : inspection.position.holdings.reduce<bigint | null>((sum, holding, index) =>
          inspection.basket.legs[index]?.status === "skipped" ? sum : sum === null || !holding.noTokens ? null : sum + BigInt(holding.noTokens.amount), 0n)?.toString() ?? null;
    return (
      <div className="sums bx-plain">
        <div><span>You paid</span><b className="num">{paid ?? "Unavailable"}</b></div>
        <div><span>If {labels[target]} wins</span><b className="num">{usdMicro(wins) ?? "Unavailable"}</b></div>
        <div><span>If another outcome wins</span><b className="num">{usdMicro(minimum) ?? "Unavailable"}</b></div>
        {cancelled !== null ? <div><span>If the market is cancelled</span><b className="num">{usdMicro(cancelled)}</b></div> : null}
        <div className={`key${gain !== null && BigInt(gain) <= 0n ? " bad" : ""}`}>
          <span>Profit if {labels[target]} wins<small>If the market resolves normally</small></span>
          <b className="fig">{signedUsdMicro(gain) ?? "—"}</b>
        </div>
        {!known ? <p className="bx-note">These figures are out of date or waiting on a transaction. Reload for current holdings.</p> : null}
      </div>
    );
  }
  // Display only: both inputs are exact micro-units from confirmed holdings.
  const profit = minimum !== null && cost !== null ? (BigInt(minimum) - BigInt(cost)).toString() : null;
  return (
    <div className="sums bx-plain">
      <div><span>You paid</span><b className="num">{paid ?? "Unavailable"}</b></div>
      <div><span>Minimum payout</span><b className="num">{usdMicro(minimum) ?? "Unavailable"}</b></div>
      <div className={`key${profit !== null && BigInt(profit) <= 0n ? " bad" : ""}`}>
        <span>Minimum profit<small>If the market resolves normally</small></span>
        <b className="fig">{signedUsdMicro(profit) ?? "—"}</b>
      </div>
      {!known ? <p className="bx-note">These figures are out of date or waiting on a transaction. Reload for current holdings.</p> : null}
    </div>
  );
}

function StopControl({ onStop, disabled, error }: { onStop: () => void; disabled: boolean; error: string | null }) {
  return (
    <div className="bx-step">
      <p className="bx-note">Stopping means no more buys can be made for this basket. Nothing is sold and nothing is sent to the network.</p>
      <button type="button" className="btn btn-ghost btn-sm bx-wide" disabled={disabled} onClick={onStop}>Stop buying for this basket</button>
      {error ? <p role="alert" className="bx-error">{error}</p> : null}
    </div>
  );
}

function Decision({ run, recovery, inspection, labels, exposure, closes, choice, onChoice, locked }: {
  run: ReturnType<typeof useBasketRun>; recovery: ReturnType<typeof useBasketRecovery>;
  inspection: TrackedBasketInspection; labels: string[];
  exposure: TrackedBasketInspection["position"]["exposure"] | null; closes: string | null;
  choice: Choice | null; onChoice: (choice: Choice) => void; locked: boolean;
}) {
  const side = sideWord(inspection.strategy);
  const missing = inspection.basket.legs.flatMap((leg, index) => leg.status === "reconciled" ? [] : [`${side} ${labels[index]}`]);
  const sellBlocked = sellBlockedReason(recovery);
  const selected: Choice = choice ?? (recovery.resume && run.canPrepare ? "finish" : !sellBlocked ? "sell" : "finish");
  // The worst result across the three outcomes if nothing more is done, from confirmed holdings and their cost.
  const results = exposure?.outcomes.map(outcome => outcome.estimatedCollateralResult?.amount ?? null) ?? [];
  const worst = results.length === 3 && results.every(value => value !== null)
    ? results.map(value => BigInt(value!)).reduce((low, value) => value < low ? value : low).toString() : null;
  const finishFigure = run.lossOffer ? `-${run.lossOffer.lockedLossMicro}` : null;
  const sellFigure = recovery.reduction?.preview.estimatedMinimumResultMicro ?? null;
  const option = (key: Choice, title: string, line: string, figure: string | null) => (
    <button type="button" className="opt" aria-pressed={selected === key} disabled={locked} onClick={() => onChoice(key)}>
      <span className="radio" />
      <span><b>{title}</b><small>{line}</small></span>
      {figure !== null && signedUsdMicro(figure) ? <b className={`fig ${toneClass(figure)}`}>{signedUsdMicro(figure)}</b> : <span />}
    </button>
  );
  return (
    <>
      <h3>Choose what to do</h3>
      <div className="opts">
        {option("finish", "Finish the basket",
          run.lossOffer ? `Buying ${missing.join(" and ")} at today's price completes the basket at a guaranteed loss.`
            : `Buy ${missing.join(" and ")} at today's price. The exact terms are shown before you approve.`,
          finishFigure)}
        {option("sell", "Sell back what you hold",
          sellFigure !== null ? "Result of the quoted sale at its minimum amount." : "Sell your holdings at today's price and close this out. Each sale shows its result before you approve.",
          sellFigure)}
        {option("keep", "Leave it as it is",
          `Keep what you hold until the market settles${closes ? ` (trading closes ${closes})` : ""}.${worst !== null ? " The figure is the worst case across the three outcomes." : ""}`,
          worst)}
      </div>

      {selected === "finish" ? <>
        {!recovery.resume && recovery.policy?.buy.reason ? <p className="bx-warn bx-gap">{recovery.policy.buy.reason}</p> : null}
        <BasketRunPanel run={run} inspection={inspection} labels={labels} variant="page" onSellInstead={() => onChoice("sell")} />
      </> : null}
      {selected === "sell" ? <SellBackPanel recovery={recovery} inspection={inspection} labels={labels} locked={locked} /> : null}
      {selected === "keep" ? <>
        <p className="assure bx-left">Nothing is sent. You can come back and finish or sell while the market is still trading.</p>
        <Link className="btn btn-ghost bx-wide" href="/positions">Back to portfolio</Link>
        <details>
          <summary>Rule out buying more</summary>
          <StopControl onStop={() => void recovery.stop()} disabled={locked} error={recovery.error} />
        </details>
      </> : null}
    </>
  );
}

function SettledAside({ inspection, market, labels, verifiedYesCancellation, lifecycle, bought, onChange }: {
  inspection: TrackedBasketInspection; market: ScannerMarket | null; labels: string[];
  verifiedYesCancellation: boolean; lifecycle: ScannerMarket["lifecycle"] | undefined; bought: number; onChange: () => void;
}) {
  // A resolved YES basket is paid only on the winning outcome; every other case is checked leg by leg.
  const payable = inspection.basket.legs.flatMap((leg, index) =>
    leg.status === "reconciled" && !verifiedYesCancellation && (inspection.strategy !== "yes" || lifecycle !== "resolved" || market?.winningLeg === index)
      ? [{ address: leg.address, index: index as Leg }] : []);
  return (
    <>
      <h3>Collect your payout</h3>
      {verifiedYesCancellation ? <p className="bx-note bx-gap">The market was cancelled and all three outcomes resolved NO, so this YES basket pays $0.00. There is nothing to collect.</p> : null}
      {bought === 0 ? <p className="bx-note bx-gap">Nothing was bought in this basket, so there is nothing to collect.</p> : null}
      {!verifiedYesCancellation && bought > 0 && payable.length === 0 ? <p className="bx-note bx-gap">None of the outcomes this basket holds pays out.</p> : null}
      {payable.length ? (
        <>
          <div className="bx-claims">
            {payable.map(leg => (
              <LegClaim key={leg.address} compact target={{ group: inspection.groupAddress, market: leg.address, legIndex: leg.index }} label={labels[leg.index]} index={leg.index} onChange={onChange} />
            ))}
          </div>
          <p className="bx-note bx-gap">{CLAIM_DISCLOSURE}</p>
        </>
      ) : null}
      <Link className="btn btn-ghost bx-wide bx-gap" href="/positions">Back to portfolio</Link>
    </>
  );
}
