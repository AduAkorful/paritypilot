"use client";

import { allBuysAre, theBuys } from "@/lib/outcomes";
import Link from "next/link";
import { useEffect, useState } from "react";
import type { BasketSaleQuote, ManualLegStatus, PortfolioBasket, PortfolioPosition } from "@paritypilot/domain";
import { WalletActivity } from "@/components/activity-view";
import { Rail, type RailStep } from "@/components/parity-bar";
import { SampleNotice } from "@/components/sample-notice";
import { MarketHolding, settlementLabel } from "@/components/portfolio-holdings";
import { Shell } from "@/components/shell";
import { backedOutcome } from "@/lib/outcome";
import { WalletDialogButton } from "@/components/wallet-dialog";
import { useLiveWallet } from "@/lib/live-session";
import { backendUrl } from "@/lib/backend";
import { signedUsdMicro, usdMicro } from "@/lib/money";
import { usePurpose, type PurposeGate } from "@/lib/purpose";
import { useQuoteClock } from "@/lib/quote-clock";
import { formatUtcDate, formatUtcShortDateTime, isoFromUnix } from "@/lib/time";
import { saleFloor } from "@/wallet/sale-mandate";
import { readWalletPositions } from "@/wallet/portfolio-client";
import { basketClaimMarkets, basketSection, type BasketSection } from "@/wallet/positions-presentation";
import { readSession } from "@/wallet/read-session";
import { listenForWalletChanges } from "@/lib/live-events";

type BasketFilter = "all" | "needs_action" | "open" | "settled";
type LedgerRow = { basket: PortfolioBasket; section: BasketSection };

const filterLabels: Record<BasketFilter, string> = { all: "All", needs_action: "Needs you", open: "Open", settled: "Settled" };

export function PositionsView() {
  const { wallet } = useLiveWallet();
  return <PositionPages key={`${wallet.session?.kind}:${wallet.session?.publicKey}`} />;
}

function PositionPages() {
  const { wallet } = useLiveWallet();
  const configured = backendUrl();
  const backendOrigin = configured.ok ? configured.origin : null;
  const [marketCursor, setMarketCursor] = useState<string>();
  const [basketCursor, setBasketCursor] = useState<string>();
  const [refresh, setRefresh] = useState(0);
  const [basketFilter, setBasketFilter] = useState<BasketFilter>("all");
  // The key names the page being shown; `refresh` reloads it in the background without blanking it.
  const positions = usePurpose("portfolio", `positions:${marketCursor ?? ""}:${basketCursor ?? ""}`,
    session => readWalletPositions(session, { marketCursor, basketCursor }), refresh, { keepDataOnError: true });
  useEffect(() => {
    const session = wallet.session && backendOrigin ? readSession(backendOrigin, wallet.session.publicKey) : null;
    if (!session || !backendOrigin || !wallet.session) return;
    return listenForWalletChanges({ backend: backendOrigin, wallet: wallet.session.publicKey, token: session.token, onChange: () => setRefresh(value => value + 1) });
  }, [wallet.session, backendOrigin]);
  useEffect(() => {
    const refreshVisible = () => { if (document.visibilityState === "visible") setRefresh(value => value + 1); };
    const timer = window.setInterval(refreshVisible, 30_000);
    document.addEventListener("visibilitychange", refreshVisible);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", refreshVisible); };
  }, []);
  const page = positions.state.phase === "ready" ? positions.state.data : null;
  const ledgerRows: LedgerRow[] = page ? page.baskets.map(basket => ({ basket, section: basketSection(basket, page.markets) })) : [];
  const attention = ledgerRows.filter(({ section }) => section === "needs_recovery" || section === "ready_to_claim");
  const open = ledgerRows.filter(({ section }) => section === "open");
  const settled = ledgerRows.filter(({ section }) => section === "complete");
  const groups = [
    { key: "needs_action" as const, title: "Needs you", rows: attention },
    { key: "open" as const, title: "Open", rows: open },
    { key: "settled" as const, title: "Settled", rows: settled },
  ].filter(group => (basketFilter === "all" || basketFilter === group.key) && group.rows.length > 0);
  const realizedMarkets = page?.markets.filter(market => market.recordedRealizedResult?.amount !== null && market.recordedRealizedResult?.amount !== undefined) ?? [];
  const recentSettlements = page?.markets.filter(market => (market.lifecycle === "resolved" || market.lifecycle === "cancelled") &&
    (market.recordedRealizedResult !== null || market.recordedProceeds !== null || market.latestClaim !== null))
    .sort((left, right) => (right.observedAtUnix ?? 0) - (left.observedAtUnix ?? 0)).slice(0, 5) ?? [];
  const maxRealizedMagnitude = realizedMarkets.reduce((largest, item) => {
    const value = BigInt(item.recordedRealizedResult!.amount);
    const magnitude = value < 0n ? -value : value;
    return magnitude > largest ? magnitude : largest;
  }, 1n);
  const summary = page
    ? `${open.length} open basket${open.length === 1 ? "" : "s"} · ${attention.length ? `${attention.length} need${attention.length === 1 ? "s" : ""} you` : "Nothing needs you"}`
    : wallet.session ? wallet.session.walletName ?? "Connected wallet" : "What you hold, what needs you, and what is ready to collect.";
  return (
    <Shell current="Positions">
      <div className="mk-head">
        <div>
          <h1 className="title">Portfolio</h1>
          <p className="sub"><span>{summary}</span></p>
        </div>
        <Link href="/scanner" className="btn btn-ghost">Find a basket</Link>
      </div>
      {wallet.session && wallet.session.kind !== "guest" ? <p className="pf-note">Basket records for {wallet.session.walletName ?? "this wallet"} are kept for this browser. Open ParityPilot in this browser to see them again.</p> : null}
      <SampleNotice leaveHref="/positions" />
      {positions.gate ? <Gate gate={positions.gate} message={positions.message ?? ""} /> : null}
      {positions.state.phase === "ready" && positions.state.refreshError ? (
        <div className="banner warn pf-banner" role="status"><b>Update failed, retrying.</b><span>Showing the last loaded records.</span></div>
      ) : null}
      {positions.state.phase === "loading" ? <LoadingState /> : null}
      {positions.state.phase === "error" ? (
        <div className="banner bad pf-banner" role="status"><b>Your records could not be loaded.</b><span>{positions.state.message}</span></div>
      ) : null}
      {page ? (
        <>
          <div className="tiles" aria-label="Baskets loaded on this page">
            <div className={`card tile${attention.length ? " pf-tile-attn" : ""}`}><span>Needs you</span><b className="fig">{attention.length}</b><small>To decide, check or collect</small></div>
            <div className="card tile"><span>Open</span><b className="fig">{open.length}</b><small>Waiting for a result</small></div>
            <div className="card tile"><span>Settled</span><b className="fig">{settled.length}</b><small>Nothing left to collect</small></div>
            <div className="card tile"><span>Baskets loaded</span><b className="fig">{ledgerRows.length}</b><small>On this page of records</small></div>
          </div>
          <div className="pf-bar">
            <div className="pf-scroll">
              <div className="segctl" role="group" aria-label="Filter baskets">
                {(Object.keys(filterLabels) as BasketFilter[]).map(value => (
                  <button key={value} type="button" aria-pressed={basketFilter === value} onClick={() => setBasketFilter(value)}>{filterLabels[value]}</button>
                ))}
              </div>
            </div>
            <p className="pf-fine">Loaded records only · Devnet, test funds</p>
          </div>
          {groups.map(group => (
            <section key={group.key} aria-labelledby={`pf-${group.key}`}>
              <h2 className="sec" id={`pf-${group.key}`}>{group.title} <span className="count">{group.rows.length}</span></h2>
              <ul className="blist">
                {group.rows.map(({ basket, section }) => <BasketCard key={basket.id} basket={basket} section={section} markets={page.markets} />)}
              </ul>
            </section>
          ))}
          {groups.length === 0 ? (ledgerRows.length ? (
            <p className="card pf-quiet">No baskets match this filter.</p>
          ) : (
            <div className="card empty">
              <h3>No baskets yet</h3>
              <p>{marketCursor || basketCursor ? "No basket records are on this page." : "Baskets you buy appear here, with what each one pays at minimum and what to do next."}</p>
              <Link href="/scanner" className="btn btn-primary">Find a basket</Link>
            </div>
          )) : null}

          {realizedMarkets.length || recentSettlements.length ? (
            <div className="pf-pair">
              {realizedMarkets.length ? (
                <section className="card panel" aria-labelledby="pf-realized">
                  <div className="panel-head"><h3 id="pf-realized">Results by market</h3><span className="pf-fine">Verified receipts only</span></div>
                  <ol className="pf-results">{realizedMarkets.map(market => {
                    const amount = BigInt(market.recordedRealizedResult!.amount);
                    const abs = amount < 0n ? -amount : amount;
                    const width = Number(abs * 10000n / maxRealizedMagnitude) / 100;
                    return (
                      <li key={market.market}>
                        <div className="pf-row"><OutcomeName market={market} /><b className={`num ${amount < 0n ? "loss" : "profit"}`}>{signedUsdMicro(market.recordedRealizedResult!.amount)}</b></div>
                        <div className="pf-track" role="img" aria-label={`${market.label} verified realized result`}><span data-negative={amount < 0n} style={{ width: `${width}%` }} /></div>
                      </li>
                    );
                  })}</ol>
                  <p className="pf-fine">Only realized results with receipt evidence appear here. This is not a time series, older history is incomplete, and no wallet-wide total is inferred from it.</p>
                </section>
              ) : null}
              <section className="card panel" aria-labelledby="pf-settlements">
                <div className="panel-head"><h3 id="pf-settlements">Recent settlements</h3><Link href="#activity" className="rcpt">All activity</Link></div>
                {recentSettlements.length ? (
                  <ul className="pf-results">{recentSettlements.map(market => (
                    <li key={market.market}>
                      <div className="pf-row"><OutcomeName market={market} /><span className="chip">{settlementLabel(market.settlementStatus)}</span></div>
                      {market.recordedRealizedResult?.amount !== null && market.recordedRealizedResult?.amount !== undefined
                        ? <p className="pf-fine"><b className={`num ${BigInt(market.recordedRealizedResult.amount) < 0n ? "loss" : "profit"}`}>{signedUsdMicro(market.recordedRealizedResult.amount)}</b> realized · Devnet</p>
                        : market.recordedProceeds?.amount !== null && market.recordedProceeds?.amount !== undefined
                          ? <p className="pf-fine"><b className="num">{usdMicro(market.recordedProceeds.amount)}</b> proceeds · cost basis unknown</p>
                          : <p className="pf-fine">Claim receipt recorded · realized result unavailable</p>}
                    </li>
                  ))}</ul>
                ) : <p className="pf-fine">Verified settlements appear here when receipt evidence is available.</p>}
                <p className="pf-fine">Loaded receipts only · older wallet history is incomplete.</p>
              </section>
            </div>
          ) : null}

          {page.markets.length ? (
            <details className="card pf-more">
              <summary><span>Holdings by outcome and receipt tools</span><small>{page.markets.length} outcome market{page.markets.length === 1 ? "" : "s"} on this page</small></summary>
              <p className="pf-fine">Everything this wallet holds, outcome by outcome, whichever basket bought it. Import receipts here if a result or cost is missing.</p>
              <ul className="pf-holdings">{page.markets.map(market => <MarketHolding key={market.market} market={market} onImport={() => setRefresh(value => value + 1)} />)}</ul>
            </details>
          ) : null}
          {page.coverage.historyIncomplete ? <p className="pf-note">Portfolio history is incomplete; results are shown only where available in loaded records.</p> : null}
          {page.coverage.truncated ? <div className="banner warn pf-banner" role="status"><b>This page is cut short.</b><span>Load the next page to continue.</span></div> : null}
        </>
      ) : null}
      {page?.coverage.inventoryUnavailable ? <div className="banner warn pf-banner" role="status"><b>Wallet holdings are unavailable.</b><span>Stored records may still be visible.</span></div> : null}
      {page?.nextMarketCursor || page?.nextBasketCursor || marketCursor || basketCursor ? (
        <div className="pf-pages">
          {page?.nextBasketCursor ? <button type="button" className="btn btn-ghost btn-sm" onClick={() => setBasketCursor(page.nextBasketCursor ?? undefined)}>Next baskets</button> : null}
          {page?.nextMarketCursor ? <button type="button" className="btn btn-ghost btn-sm" onClick={() => setMarketCursor(page.nextMarketCursor ?? undefined)}>Next holdings</button> : null}
          {marketCursor || basketCursor ? <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setMarketCursor(undefined); setBasketCursor(undefined); }}>Back to first page</button> : null}
        </div>
      ) : null}
      {positions.gate ? null : <WalletActivity />}
    </Shell>
  );
}

/** A market has several outcomes, each with its own result, so a row names the outcome as well as the market. */
function OutcomeName({ market }: { market: PortfolioPosition }) {
  const named = market.groupName && market.label !== market.groupName;
  return <span className="pf-outcome">{market.groupName ?? market.label}{named ? <small>{market.label}</small> : null}</span>;
}

function LoadingState() {
  return (
    <div role="status" aria-label="Loading your wallet records">
      <div className="tiles">
        {[0, 1, 2, 3].map(index => <div key={index} className="card tile skel"><i style={{ width: "50%" }} /><i style={{ height: 34, width: "40%" }} /><i style={{ width: "70%" }} /></div>)}
      </div>
      <div className="blist pf-skel">
        {[0, 1].map(index => <div key={index} className="card skel"><i style={{ width: "45%" }} /><i style={{ width: "80%" }} /><i style={{ width: "30%" }} /></div>)}
      </div>
    </div>
  );
}

function Gate({ gate, message }: { gate: PurposeGate; message: string }) {
  const needsWallet = gate === "no_wallet";
  const needsNetworkSwitch = gate === "wrong_network";
  return (
    <div className="card empty">
      <h3>{needsWallet ? "Your baskets live here" : needsNetworkSwitch ? "Switch to Solana Devnet" : "Portfolio is unavailable"}</h3>
      <p>{needsWallet
        ? "Connect a wallet to see what you hold, what needs you, and what is ready to collect."
        : needsNetworkSwitch
          ? "Your wallet is on another network. Switch it to Solana Devnet to load your baskets."
          : message}</p>
      {needsWallet || needsNetworkSwitch ? <WalletDialogButton className="btn btn-primary">{needsNetworkSwitch ? "Switch wallet network" : "Connect wallet"}</WalletDialogButton> : null}
    </div>
  );
}

const legWords: Record<ManualLegStatus, string> = {
  skipped: "Not part of this position",
  ready: "Not bought yet",
  awaiting_signature: "Waiting for your approval",
  submitted: "Sent, confirming",
  confirmed: "Confirming",
  unknown: "Status unknown",
  reconciled: "Bought",
  failed: "Did not go through",
};

/** What the card's one button says and what its rail shows, from the basket's recorded status. */
/** What selling a complete basket returns now, beside what holding it pays. The basket page does the selling. */
function SaleLine({ sale }: { sale: BasketSaleQuote }) {
  const expired = useQuoteClock(sale.validUntilUnix);
  if (expired) return null;
  const floor = saleFloor(sale.minimumMicro);
  // Display only: exact micro-unit amounts from the quote.
  const against = sale.holdMinimumMicro !== null ? (BigInt(floor) - BigInt(sale.holdMinimumMicro)).toString() : null;
  return (
    <p className="bk-sale">
      Sell now for at least <b className="num">{usdMicro(floor)}</b>
      {sale.holdMinimumMicro !== null ? <> · hold for at least <b className="num">{usdMicro(sale.holdMinimumMicro)}</b>, settling no earlier than <time dateTime={isoFromUnix(sale.endUnix)}>{formatUtcShortDateTime(sale.endUnix)}</time></> : null}
      {against !== null ? <> · selling now is <b className={`num ${BigInt(against) < 0n ? "loss" : "profit"}`}>{signedUsdMicro(against)}</b> against holding</> : null}
    </p>
  );
}

function basketStage(basket: PortfolioBasket, section: BasketSection, bought: number | null, total: number, backing: boolean) {
  const progress = bought === null ? undefined : `${bought} of ${total} bought`;
  const noun = backing ? "position" : "basket";
  const all = allBuysAre(total);
  const steps = (first: RailStep, second: RailStep, third: RailStep): RailStep[] => [first, second, third];
  if (section === "complete") {
    return {
      action: `View ${noun}`, chip: { tone: "", text: "Settled" },
      text: backing ? "The market is settled and nothing is left to collect." : "Every outcome is settled and nothing is left to collect.",
      rail: steps({ label: "Bought", state: "done" }, { label: "Result", state: "done" }, { label: "Paid", state: "done", note: "Closed" }),
    };
  }
  if (section === "ready_to_claim") {
    return {
      action: "Collect payout", chip: { tone: "good", text: "Payout ready" },
      text: "A payout is ready. One claim per outcome collects everything this wallet holds on that outcome.",
      rail: steps({ label: "Bought", state: "done" }, { label: "Result", state: "done" }, { label: "Paid", state: "now", note: "Ready to collect" }),
    };
  }
  if (basket.status === "unavailable") {
    return {
      action: `View ${noun}`, chip: { tone: "warn", text: "Details unavailable" },
      text: `This ${noun}'s details could not be verified from stored records.`,
      rail: steps({ label: "Bought", state: "stuck", note: "Unverified" }, { label: "Result", state: "todo" }, { label: "Paid", state: "todo" }),
    };
  }
  if (basket.status === "pending") {
    return {
      action: "Check status", chip: { tone: "warn", text: "Confirming a transaction" },
      text: "A transaction is still being confirmed. Check its status before trying again.",
      rail: steps({ label: "Bought", state: "stuck", note: progress }, { label: "Result", state: "todo" }, { label: "Paid", state: "todo" }),
    };
  }
  if (basket.status === "partial") {
    return {
      action: "Decide what to do", chip: { tone: "warn", text: progress ?? "Partly bought" },
      text: backing ? `Only some of ${theBuys(total)} went through, so this position is not complete yet. See where that leaves you before continuing.`
        : `Only some of ${theBuys(total)} went through, so this is not a full basket yet. See where that leaves you before continuing.`,
      rail: steps({ label: "Bought", state: "stuck", note: progress }, { label: "Result", state: "todo" }, { label: "Paid", state: "todo" }),
    };
  }
  if (basket.status === "stopped") {
    return {
      action: "Decide what to do", chip: { tone: "warn", text: "Stopped" },
      text: `This ${noun} is stopped. See what you hold and your options.`,
      rail: steps({ label: "Bought", state: "stuck", note: progress }, { label: "Result", state: "todo" }, { label: "Paid", state: "todo" }),
    };
  }
  if (basket.status === "complete") {
    return {
      action: `View ${noun}`, chip: null,
      text: `${all} confirmed. Waiting for the market's result; a payout may still be pending.`,
      rail: steps({ label: "Bought", state: "done" }, { label: "Result", state: "now", note: "Waiting" }, { label: "Paid", state: "todo" }),
    };
  }
  return {
    action: "Finish buying", chip: { tone: "", text: progress ?? "Not bought yet" },
    text: total === 1 ? "Recorded, but not bought yet." : `Recorded, but ${theBuys(total)} are not done. Continue with the next one.`,
    rail: steps({ label: "Bought", state: "now", note: progress }, { label: "Result", state: "todo" }, { label: "Paid", state: "todo" }),
  };
}

function BasketCard({ basket, section, markets }: LedgerRow & { markets: PortfolioPosition[] }) {
  const legs = basket.basket?.legs ?? null;
  const bought = legs ? legs.filter(leg => leg.status === "reconciled").length : null;
  const used = legs ? legs.filter(leg => leg.status !== "skipped") : null;
  const total = used?.length ?? 3;
  const target = legs ? backedOutcome(legs, basket.strategy) : null;
  const targetLabel = target === null || !legs ? null : basket.legLabels?.[target] ?? markets.find(row => row.market === legs[target]!.address)?.label ?? `Outcome ${target + 1}`;
  const stage = basketStage(basket, section, bought, total, target !== null);
  const claims = basketClaimMarkets(basket, markets);
  // A claim collects the wallet's whole balance on an outcome, so the figure is labelled as a wallet total, not as this basket's share.
  const ready = section === "ready_to_claim" ? claims.filter(market => market.claimable) : [];
  const readyTotal = ready.reduce((sum, market) => sum + BigInt(market.claimable!.amount), 0n);
  const needsYou = section === "needs_recovery" || section === "ready_to_claim";
  const href = `/basket/${basket.id}`;
  // Backing one outcome by holding NO on every other is several buys; the row says so.
  const viaOthers = target !== null && (basket.strategy ?? "no") === "no" && total > 1;
  const canEstimateExit = target === null && section === "open" && basket.status === "complete" && !basket.basket?.stopped && basket.version !== null;
  return (
    <li className={`card bk${section === "needs_recovery" ? " attn" : ""}`}>
      <div className="pf-main">
        <h3><Link href={href}>{basket.groupName || "Market name unavailable"}</Link></h3>
        <div className="meta">
          <span className="chip side">{targetLabel !== null ? `Backing ${targetLabel}${viaOthers ? " with NO on the others" : ""}` : `${(basket.strategy ?? "no").toUpperCase()} basket`}</span>
          {stage.chip ? <span className={`chip ${stage.chip.tone}`}>{stage.chip.text}</span> : null}
          <span>{basket.createdAtUnix && basket.createdAtUnix > 0 ? `Started ${formatUtcDate(basket.createdAtUnix)}` : "Start date unavailable"}</span>
        </div>
        <p className="meta">{stage.text}</p>
        {canEstimateExit && basket.sale ? <SaleLine sale={basket.sale} /> : null}
        {legs ? (
          <details className="pf-legs">
            <summary>{theBuys(total).replace(/^t/, "T")}</summary>
            {viaOthers ? <p className="pf-fine">This position backs {targetLabel} by holding NO on every other outcome, so it is one buy per other outcome.</p> : null}
            {legs ? (
              <ol>
                {legs.map((leg, index) => {
                  if (leg.status === "skipped") return null;
                  const market = markets.find(row => row.market === leg.address);
                  return <li key={leg.address}><span>{target !== null ? `${(basket.strategy ?? "no").toUpperCase()} ` : ""}{basket.legLabels?.[index] ?? market?.label ?? `Outcome ${index + 1}`}</span><span>{legWords[leg.status] ?? leg.status.replaceAll("_", " ")}</span></li>;
                })}
              </ol>
            ) : null}
            <p className="pf-fine">Market {basket.groupAddress.slice(0, 5)}…{basket.groupAddress.slice(-5)}</p>
            
          </details>
        ) : null}
      </div>
      <Rail steps={stage.rail} />
      <div className="bk-num">
        {ready.length ? (
          <>
            <span>Payout ready</span>
            <b className="fig profit">{usdMicro(readyTotal)}</b>
            <small>Budget <span className="num">{usdMicro(basket.budgetMicro)}</span> · wallet total on {ready.length === 1 ? "the paying outcome" : `${ready.length} paying outcomes`}</small>
          </>
        ) : (
          <>
            <span>{target !== null ? "Paid, at most" : "Budget"}</span>
            <b className="fig">{usdMicro(basket.budgetMicro)}</b>
            <small>{bought === null ? "Buys unavailable" : `${bought} of ${total} bought`} · Devnet</small>
          </>
        )}
      </div>
      <div className="bk-act">
        <Link href={href} className={`btn ${needsYou ? "btn-primary" : "btn-ghost"}`}>{stage.action}</Link>
      </div>
    </li>
  );
}
