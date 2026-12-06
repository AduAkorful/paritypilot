"use client";

import { countWord } from "@/lib/outcomes";
import { marketOrigin } from "@/components/markets-shared";
import { AlertMeButton } from "@/components/panel-dialog";
import Link from "next/link";
import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { SCANNER_MAX_AGE_SECONDS, signedDriftPpm, type ScannerMarket } from "@paritypilot/domain";
import { BasketDetails, BuyTicket, MobileBuyBar, useBuyTicket } from "@/components/buy-ticket";
import { OutcomeTicket } from "@/components/outcome-ticket";
import { LastRecordedPrices } from "@/components/last-recorded-prices";
import { outcomeClass, ParityBar, pricePoints } from "@/components/parity-bar";
import { Shell } from "@/components/shell";
import { backendUrl } from "@/lib/backend";
import { useQuoteClock } from "@/lib/quote-clock";
import { useLoad, usePollingLoad, type SeededLoad } from "@/lib/load";
import { BACKING_AT_RISK_MICRO, bestRoute, centsLabel } from "@/lib/outcome";
import { usdMicro, yesPercent } from "@/lib/money";
import { gapMeaning, yesSumLabel } from "@/lib/parity";
import { formatUtcDateTime, isoFromUnix } from "@/lib/time";
import { routeBudget } from "@/lib/rows";
import { readOutcomeQuotes, readScannerMarket, type ScannerSizeView } from "@/scanner/client";
import { creatorSummary, waitLabel } from "@/lib/creator";
import { readMarketAvailability } from "@/wallet/market-availability";
import { listenForMarketChanges } from "@/lib/live-events";

const MarketHistory = dynamic(() => import("@/components/market-history").then(module => module.MarketHistory), {
  loading: () => <div className="card panel"><div className="skel" aria-hidden="true"><i /><i style={{ height: 150 }} /></div><p className="sr-only" role="status">Loading recorded history.</p></div>,
});

const hostedActions = [["buy", "Buying a basket"], ["reduce", "Selling back"], ["claim", "Collecting a payout"]] as const;

const lifecycleChip: Record<ScannerMarket["lifecycle"], { label: string; tone: string }> = {
  active: { label: "Open", tone: " good" },
  pending_start: { label: "Not started", tone: " warn" },
  resolution_pending: { label: "Awaiting result", tone: " warn" },
  resolved: { label: "Settled", tone: "" },
  cancelled: { label: "Cancelled", tone: " warn" },
  unavailable: { label: "Unavailable", tone: " warn" },
};

type Side = "yes" | "no";

export function MarketView({ group, initialMarket, initialSize = null }: {
  group: string; initialMarket: ScannerMarket | null; initialSize?: SeededLoad<ScannerSizeView> | null;
}) {
  const configured = backendUrl();
  const params = useSearchParams();
  const budget = routeBudget(params.get("budget"));
  const strategy: Side = params.get("strategy") === "yes" ? "yes" : "no";
  const [refresh, setRefresh] = useState(0);
  const marketKey = `${group}:${budget}:${strategy}`;
  const market = useLoad(configured.ok ? marketKey : null, (signal) => {
    if (!configured.ok) return Promise.reject(new Error(configured.reason));
    return readScannerMarket({ backend: configured.origin, group, budgetMicro: budget, strategy, signal });
  }, refresh, initialMarket ? { key: marketKey, data: initialMarket } : undefined, { keepDataOnError: true });
  const refreshFailed = market.phase === "ready" && Boolean(market.refreshError);
  // While a failed refresh is retried, the last good market stays on screen with a notice.
  useEffect(() => {
    if (!refreshFailed) return;
    const timer = window.setTimeout(() => setRefresh(value => value + 1), 10_000);
    return () => window.clearTimeout(timer);
  }, [refreshFailed, refresh]);
  useEffect(() => listenForMarketChanges(() => setRefresh(value => value + 1), group), [group]);
  const row = market.phase === "ready" ? market.data : null;
  const closed = row !== null && row.lifecycle !== "active" && row.lifecycle !== "pending_start";
  return (
    <Shell current="Market" connection={row ? (closed ? "closed" : row.quoteState === "stale" ? "stale" : row.quoteState === "unavailable" ? "unavailable" : "current") : undefined}>
      {refreshFailed ? <div className="banner warn mt-banner" role="status"><b>Update failed</b><span>Retrying. This is the last market data that loaded.</span></div> : null}
      {configured.ok && (market.phase === "loading" || market.phase === "idle") ? <Reading /> : null}
      {market.phase === "error" ? <Unavailable body={market.message} /> : null}
      {!configured.ok ? <Unavailable body={configured.reason} /> : null}
      {row && closed ? <Closed row={row} budget={budget} strategy={strategy} /> : null}
      {row && !closed ? <Open key={group} row={row} budget={budget} strategy={strategy} initialMarket={initialMarket} initialSize={initialSize} initialBacking={/^[012]$/.test(params.get("back") ?? "") ? Number(params.get("back")) : null} /> : null}
    </Shell>
  );
}

function Open({ row, budget, strategy, initialMarket, initialSize, initialBacking }: {
  row: ScannerMarket; budget: bigint; strategy: Side; initialMarket: ScannerMarket | null; initialSize: SeededLoad<ScannerSizeView> | null;
  /** An outcome named in the link opens its ticket straight away. */
  initialBacking: number | null;
}) {
  const ticket = useBuyTicket({ group: row.groupAddress, budget, strategy, initialMarket, initialSize });
  // Backing one outcome takes over the ticket; the basket ticket's own state is kept for the way back.
  const [backing, setBacking] = useState<number | null>(initialBacking);
  const back = (index: number) => {
    setBacking(index);
    // On a phone the ticket sits below the prices, so bring it into view.
    window.requestAnimationFrame(() => document.getElementById("ticket")?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
  };
  // The ticket's quote arrives with its own market snapshot; show whichever price observation is newer.
  const seen = ticket.market && (ticket.market.priceObservedAtUnix ?? 0) > (row.priceObservedAtUnix ?? 0) ? ticket.market : row;
  const priceExpired = useQuoteClock(seen.priceObservedAtUnix === null ? null : seen.priceObservedAtUnix + SCANNER_MAX_AGE_SECONDS);
  // The last prices stay on screen; the ticket prices the basket again before anything is bought.
  const live = seen.yesPrices !== null && seen.lifecycle === "active";
  void priceExpired;
  const prices = live ? seen.yesPrices : null;
  const drift = prices ? signedDriftPpm(prices) : null;
  const profitable = !ticket.expired && (ticket.hasPositiveEstimate ||
    (ticket.otherSide?.status === "estimate" && /^[1-9]\d*$/.test(ticket.otherSide.protectedSurplusMicro ?? "")));
  const chip = lifecycleChip[row.lifecycle];
  // What backing each outcome costs by its cheaper way. Shown on the cards so there is something to do when no basket pays.
  const configured = backendUrl();
  const [pricesNonce, setPricesNonce] = useState(0);
  const group = row.groupAddress;
  useEffect(() => listenForMarketChanges(() => setPricesNonce(value => value + 1), group), [group]);
  const backingPrices = usePollingLoad(configured.ok && row.lifecycle === "active" ? `backing:${group}` : null, signal => {
    if (!configured.ok) return Promise.reject(new Error(configured.reason));
    return readOutcomeQuotes({ backend: configured.origin, group, amountMicro: BACKING_AT_RISK_MICRO, signal });
  }, pricesNonce, 15_000);
  const showOutcomes = () => {
    const node = document.getElementById("mt-outcomes");
    node?.scrollIntoView({ block: "center", behavior: "smooth" });
    node?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
  };
  return (
    <>
      <Link className="crumb" href={`/scanner?budget=${budget}&strategy=${strategy}`}>← Markets</Link>
      <div className="mk">
        <div className="mt-col">
          <Heading row={row} chip={chip} />
          <section className="card gapcard" aria-label="Outcome prices against 100%">
            <div className="gapcard-top">
              <div><div className="lab">Sum of the {countWord(row.outcomeLabels.length)} YES prices{live ? "" : " · no live price"}</div><div className="big fig">{yesSumLabel(drift)}</div></div>
              <p className="say">{live ? <>{gapMeaning(drift)} Fees and price impact decide whether a basket still pays; the ticket shows the result after both.</>
                : "Live prices are not available right now. The 100% mark stays in place; figures return with the next price."}</p>
            </div>
            <ParityBar size="lg" labels flat={!profitable} outcomes={row.outcomeLabels.map((name, index) => ({ name, price: prices ? prices[index] ?? null : null }))} />
          </section>
          <div className="mt-outs-head">
            <h2 className="mt-h2">Back one outcome</h2>
            <p>{backingPrices.data ? <>What each $1.00 of payout costs if that outcome wins, by the cheaper of two ways, after fees and price impact at {usdMicro(BACKING_AT_RISK_MICRO)}.</>
              : "Pick an outcome to price both ways of backing it: buying YES on it, or buying NO on every other outcome."}</p>
          </div>
          <div className="outs" id="mt-outcomes">
            {row.outcomeLabels.map((name, index) => {
              const yes = prices ? prices[index] ?? null : null;
              const no = live && seen.noPrices ? seen.noPrices[index] ?? null : null;
              const choice = backingPrices.data?.outcomes[index];
              const best = choice ? bestRoute(choice) : null;
              return (
                <div key={`${name}-${index}`} className={`card out ${outcomeClass(index)}`}>
                  <div className="out-name"><i className="dot" />{name}</div>
                  <div className="out-price">
                    {yes === null ? <b className="fig" aria-label="Live price unavailable">—</b> : <b className="fig" title={`${yesPercent(yes)}%`}>{pricePoints(yes)}¢</b>}
                    <span>{yes === null ? "YES price" : no === null ? "YES" : `YES · NO ${pricePoints(no)}¢`}</span>
                  </div>
                  <div className="out-foot">
                    <span>{row.winningLeg === index ? "Winning outcome" : row.legsFinalized?.[index] ? "Finalized"
                      : best ? <><b className="num">{centsLabel(best.pricePpm)}</b> per $1.00{best.route === "indirect" ? ", by NO on the others" : ", by YES"}</>
                      : `One of the ${countWord(row.outcomeLabels.length)} ${strategy.toUpperCase()} buys`}</span>
                    {!(ticket.run && !ticket.runComplete) ? <button type="button" className="pp-link" aria-pressed={backing === index} onClick={() => back(index)}>Back this outcome</button> : null}
                  </div>
                </div>
              );
            })}
          </div>
          <p className="mt-fine">{strategy === "yes"
            ? "A YES basket buys YES on every outcome. If the market resolves normally, only the YES shares on the winning outcome pay. A cancelled market is treated separately, under the rules below."
            : "A NO basket buys NO on every outcome. If the market resolves normally, the NO positions on the outcomes that do not win pay."}</p>
          <BasketDetails ticket={ticket} />
          <History group={row.groupAddress} budget={budget} strategy={strategy} />
          <Rules row={row} budget={budget} />
        </div>
        {backing !== null ? <OutcomeTicket row={row} target={backing} onClose={() => setBacking(null)} /> : <BuyTicket ticket={ticket} onBackOutcome={showOutcomes} />}
      </div>
      {backing === null ? <MobileBuyBar ticket={ticket} /> : null}
    </>
  );
}

function Closed({ row, budget, strategy }: { row: ScannerMarket; budget: bigint; strategy: Side }) {
  const chip = lifecycleChip[row.lifecycle];
  const winner = row.lifecycle === "resolved" && row.winningLeg !== null ? row.outcomeLabels[row.winningLeg] : null;
  return (
    <>
      <Link className="crumb" href={`/scanner?budget=${budget}&strategy=${strategy}`}>← Markets</Link>
      <div className="mk">
        <div className="mt-col">
          <Heading row={row} chip={chip} winner={winner} />
          <LastRecordedPrices group={row.groupAddress} winningLeg={row.lifecycle === "resolved" ? row.winningLeg : null} cancelled={row.lifecycle === "cancelled"} />
          <History group={row.groupAddress} budget={budget} strategy={strategy} />
          <Rules row={row} budget={budget} />
        </div>
        <aside className="card ticket mt-ticket" aria-label="Trading closed">
          <h3>Trading closed <span className={`chip${chip.tone}`}>{chip.label}</span></h3>
          {winner ? <div className="done-box"><span className="muted">Result</span><b className="fig mt-done">{winner} won</b><p>Payouts follow the rules on this page.</p></div> : null}
          <p className="mt-note">{row.lifecycle === "cancelled" ? "This market was cancelled. What a cancelled market pays is set out in the rules on this page."
            : row.lifecycle === "resolution_pending" ? "Trading has ended and the final outcome is not recorded yet."
            : row.lifecycle === "unavailable" ? "This market cannot be read right now, so nothing can be bought."
            : "Trading has ended. The prices beside this are the last ones recorded, with the time they were observed, not live quotes."}</p>
          <Link className="btn btn-buy" href="/positions">See your baskets in Portfolio</Link>
          <Link className="btn btn-ghost mt-wide" href={`/scanner?budget=${budget}&strategy=${strategy}`}>Back to markets</Link>
          <p className="assure">A basket you hold here, and any payout to collect, is listed in Portfolio.</p>
        </aside>
      </div>
    </>
  );
}

function Heading({ row, chip, winner = null }: { row: ScannerMarket; chip: { label: string; tone: string }; winner?: string | null }) {
  const evidence = row.review;
  return (
    <>
      <h1 className="title">{row.name}</h1>
      <div className="mk-title">
        <span className={`chip${chip.tone}`}>{chip.label}</span>
        {winner ? <span className="chip good">{winner} won</span> : null}
        <span>{marketOrigin(row)}</span><span aria-hidden="true">·</span>
        <span>{row.lifecycle === "active" || row.lifecycle === "pending_start" ? "Closes" : "Closed"} <time dateTime={isoFromUnix(row.endUnix)}>{formatUtcDateTime(row.endUnix)}</time></span>
      </div>
      <p className="mt-sub">Expected settlement: {evidence.expectedSettlement && evidence.settlementTimingSource ? <>{evidence.expectedSettlement} · <a href={evidence.settlementTimingSource} className="pp-link">Source</a></> : "not announced"}</p>
    </>
  );
}

function History({ group, budget, strategy }: { group: string; budget: bigint; strategy: Side }) {
  const [visible, setVisible] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = anchor.current;
    if (!node || typeof IntersectionObserver === "undefined") { setVisible(true); return; }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { setVisible(true); observer.disconnect(); }
    }, { rootMargin: "500px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [group]);
  return <div ref={anchor} className="mt-history">{visible ? <MarketHistory group={group} budget={budget} strategy={strategy} /> : <p className="mt-note">Recorded history loads when you reach it.</p>}</div>;
}

function Rules({ row, budget }: { row: ScannerMarket; budget: bigint }) {
  const configured = backendUrl();
  const evidence = row.review;
  const automatic = row.reviewedBy === "automatic";
  const [detailsOpen, setDetailsOpen] = useState(false);
  const availability = useLoad(configured.ok && detailsOpen ? `${row.groupAddress}:${row.slot}` : null, signal => {
    if (!configured.ok) throw new Error(configured.reason);
    return readMarketAvailability(configured.origin, row.groupAddress, signal);
  });
  return (
    <section className="card panel" aria-labelledby="mt-rules-title">
      <div className="panel-head"><h3 id="mt-rules-title">How this market settles</h3><span className="chip">{automatic ? "Checked automatically" : "Reviewed"}</span></div>
      <div className="rules">
        {automatic ? <p><strong>Not reviewed by a person:</strong> this market was listed after automatic onchain checks. Its creator wrote the outcomes and is the only one who can name the winner.</p> : null}
        <p><strong>Result:</strong> {evidence.normalResolution}</p>
        <p><strong>If it is cancelled:</strong> {evidence.cancellationRules}</p>
        <p><strong>After it settles:</strong> your payout waits in <Link href="/positions" className="pp-link">Portfolio</Link> until you collect it.</p>
      </div>
      <Creator row={row} />
      <details className="mt-more" onToggle={event => setDetailsOpen(event.currentTarget.open)}>
        <summary>More about this market</summary>
        <dl className="mt-details">
          <div><dt>Market closes</dt><dd><time dateTime={isoFromUnix(row.endUnix)}>{formatUtcDateTime(row.endUnix)}</time></dd></div>
          <div><dt>Expected settlement</dt><dd>{evidence.expectedSettlement && evidence.settlementTimingSource ? <>{evidence.expectedSettlement} · <a href={evidence.settlementTimingSource} className="pp-link">Source</a></> : "Settlement timing not announced"}</dd></div>
          <div><dt>Settlement evidence</dt><dd>{evidence.settlementEvidence}</dd></div>
          <div><dt>Market authority</dt><dd className="num mt-break">{row.authority}</dd></div>
          {availability.phase === "loading" ? <div><dt>What is available</dt><dd>Checking…</dd></div> : null}
          {availability.phase === "error" ? <div><dt>What is available</dt><dd>Availability could not be checked.</dd></div> : null}
          {availability.phase === "ready" ? hostedActions.map(([action, label]) => <div key={action}>
            <dt>{label}</dt>
            <dd>{availability.data[action].enabled ? "Available" : availability.data[action].reason ?? "Unavailable"}</dd>
          </div>) : null}
        </dl>
        <p className="mt-links">
          <Link href={`/quality/${row.groupAddress}`} className="pp-link">See where the price record has gaps</Link>
          <AlertMeButton budget={String(budget)} className="pp-link">Alert me about this amount</AlertMeButton>
        </p>
      </details>
    </section>
  );
}

/** Who names the result, and what they did with every other market of theirs that was observed. */
function Creator({ row }: { row: ScannerMarket }) {
  const record = row.creator;
  if (!record) return null;
  return (
    <div className="mt-creator" aria-labelledby="mt-creator-title">
      <h4 id="mt-creator-title">Who decides the result</h4>
      <p>One account, the market&rsquo;s creator: <span className="num mt-break">{row.authority}</span>. Nobody else can name the winner or cancel.</p>
      <p className="mt-creator-sum">{creatorSummary(record)}</p>
      {record.ended > 0 ? <dl className="facts mt-creator-facts">
        <div><dt>Winner named</dt><dd className="num">{record.settled}</dd></div>
        <div><dt>Cancelled</dt><dd className="num">{record.cancelled}</dd></div>
        <div><dt>Still waiting</dt><dd className={`num${record.awaiting > 0 ? " warn" : ""}`}>{record.awaiting}</dd></div>
        <div><dt>Longest wait so far</dt><dd className="num">{record.longestWaitSeconds === null ? "None" : waitLabel(record.longestWaitSeconds)}</dd></div>
        <div><dt>Typical time to a result</dt><dd className="num">{record.typicalResultSeconds === null ? "Not recorded yet" : waitLabel(record.typicalResultSeconds)}</dd></div>
      </dl> : null}
      <p className="mt-fine">Counted from every market by this creator seen on PREDICT&rsquo;s Devnet program. {record.timedResults > 0
        ? `Time to a result is the middle value of the ${record.timedResults} result${record.timedResults === 1 ? "" : "s"} ParityPilot saw arrive.`
        : "Time to a result is recorded only for results ParityPilot sees arrive."} A good record is not a promise about this market.</p>
    </div>
  );
}

function Reading() {
  return (
    <div aria-busy="true">
      <div className="skel" aria-hidden="true">
        <i style={{ width: 90 }} />
        <i style={{ maxWidth: 560, height: 46, marginTop: 16 }} />
        <i style={{ maxWidth: 380, marginTop: 14 }} />
        <i style={{ height: 190, marginTop: 26, borderRadius: 16 }} />
        <i style={{ height: 120, marginTop: 12, borderRadius: 16 }} />
      </div>
      <p className="sr-only" role="status">Reading the market.</p>
    </div>
  );
}

function Unavailable({ body }: { body: string }) {
  return (
    <div className="card empty" role="status">
      <h3>This market could not be loaded</h3>
      <p>{body}</p>
      <Link href="/scanner" className="btn btn-primary">Back to markets</Link>
    </div>
  );
}
