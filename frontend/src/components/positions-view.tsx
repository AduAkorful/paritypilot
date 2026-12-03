"use client";

import Link from "next/link";
import { WalletDialogButton } from "@/components/wallet-dialog";
import { useEffect, useState } from "react";
import type { PortfolioBasket, PortfolioPosition, WalletExitEstimate } from "@paritypilot/domain";
import { Shell } from "@/components/shell";
import { useLiveWallet } from "@/lib/live-session";
import { backendUrl } from "@/lib/backend";
import { musdc, signedMusdc, sol } from "@/lib/money";
import { usePurpose } from "@/lib/purpose";
import { useActionScope } from "@/lib/action-scope";
import { useQuoteClock } from "@/lib/quote-clock";
import { requestWalletPortfolio } from "@/wallet/read-auth";
import { readBasketExitEstimate } from "@/wallet/basket-client";
import { readWalletExitEstimate, readWalletPositions } from "@/wallet/portfolio-client";
import { basketClaimMarkets, basketSection, type BasketSection } from "@/wallet/positions-presentation";
import { readSession } from "@/wallet/read-session";
import { listenForWalletChanges } from "@/lib/live-events";

const action = "inline-block rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper";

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
  const positions = usePurpose("portfolio", `positions:${refresh}:${marketCursor ?? ""}:${basketCursor ?? ""}`,
    session => readWalletPositions(session, { marketCursor, basketCursor }));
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
  const basketsBySection = page ? (Object.keys(sectionLabels) as BasketSection[]).map(section => ({
    section,
    baskets: page.baskets.filter(basket => basketSection(basket, page.markets) === section),
  })).filter(item => item.baskets.length > 0) : [];
  return (
    <Shell current="Positions" step="basket">
      {positions.message ? <Gate message={positions.message} /> : null}
      {positions.state.phase === "loading" ? <p className="text-sm text-muted">Reading positions.</p> : null}
      {positions.state.phase === "error" ? <p className="max-w-xl text-sm text-held">{positions.state.message}</p> : null}
      {positions.state.phase === "ready" && positions.state.data.markets.length === 0 && positions.state.data.baskets.length === 0 ? <Empty /> : null}
      {positions.state.phase === "ready" && (positions.state.data.markets.length > 0 || positions.state.data.baskets.length > 0) ? (
        <div className="max-w-3xl">
          <div className="flex flex-wrap items-end justify-between gap-4"><div><p className="text-sm text-rule">Your wallet</p><h1 className="mt-2 text-3xl font-medium tracking-tight">Positions</h1><p className="mt-2 text-sm text-muted">Review your baskets, holdings and settlement status.</p></div><Link href="/activity" className="text-sm text-rule">View activity →</Link></div>
          {positions.state.data.baskets.length ? <><div className="mt-8 flex flex-wrap items-end justify-between gap-2"><h2 className="text-lg font-medium">Basket status</h2><p className="text-xs text-muted">Counts cover the baskets loaded on this page.</p></div><div className="mt-3 grid gap-5">{basketsBySection.map(({ section, baskets }) => <section key={section} aria-labelledby={`positions-${section}`}><h3 id={`positions-${section}`} className="mb-2 text-sm font-medium text-rule">{sectionLabels[section]} <span className="font-mono text-muted">{baskets.length}</span></h3><ul className="space-y-2">{baskets.map(basket => <BasketRow key={basket.id} basket={basket} section={section} markets={page!.markets} />)}</ul></section>)}</div></> : null}
          {positions.state.data.markets.length ? <h2 className="mt-8 text-lg font-medium">Market holdings</h2> : null}
          <ul className="mt-3 space-y-2">
            {positions.state.data.markets.map((market) => <MarketRow key={market.market} market={market} onImport={() => setRefresh(value => value + 1)} />)}
          </ul>
          {positions.state.data.coverage.historyIncomplete ? <p className="mt-4 text-sm text-muted">History is incomplete.</p> : null}
          {positions.state.data.coverage.truncated ? <p className="text-sm text-held">This page is truncated.</p> : null}
        </div>
      ) : null}
      {page?.coverage.inventoryUnavailable ? <p className="mt-4 text-sm text-held">Wallet inventory is unavailable. Stored records may still be visible.</p> : null}
      <div className="mt-4 flex flex-wrap gap-3">
        {page?.nextMarketCursor ? <button type="button" className={action} onClick={() => setMarketCursor(page.nextMarketCursor ?? undefined)}>Next markets</button> : null}
        {page?.nextBasketCursor ? <button type="button" className={action} onClick={() => setBasketCursor(page.nextBasketCursor ?? undefined)}>Next baskets</button> : null}
        {marketCursor || basketCursor ? <button type="button" className={action} onClick={() => { setMarketCursor(undefined); setBasketCursor(undefined); }}>First page</button> : null}
      </div>
    </Shell>
  );
}

function Empty() {
  return (
    <section className="max-w-xl">
      <h1 className="text-3xl font-medium tracking-tight">Your positions</h1>
      <p className="mt-3 max-w-md text-sm leading-6 text-muted">Your baskets and market holdings will appear here as they are recorded and reconciled.</p>
      <Link href="/scanner" className={`mt-6 ${action}`}>Explore markets</Link>
    </section>
  );
}

function Gate({ message }: { message: string }) {
  return (
    <section className="max-w-xl">
      <h1 className="text-3xl font-medium tracking-tight">Your positions</h1>
      <p className="mt-3 text-sm text-muted">{message}</p>
      <WalletDialogButton className={`mt-6 ${action}`}>{message === "Switch your wallet to Solana Devnet." ? "Switch wallet network" : "Connect wallet"}</WalletDialogButton>
    </section>
  );
}

const sectionLabels: Record<BasketSection, string> = {
  needs_recovery: "Needs attention",
  ready_to_claim: "Ready to claim",
  open: "Open",
  complete: "Complete",
};

function BasketRow({ basket, section, markets }: { basket: PortfolioBasket; section: BasketSection; markets: PortfolioPosition[] }) {
  const reconciled = basket.basket?.legs.filter(leg => leg.status === "reconciled").length ?? null;
  const claims = basketClaimMarkets(basket, markets);
  const description = basket.status === "unavailable" ? "Basket details could not be verified from stored state."
    : basket.status === "pending" ? "A transaction is pending. Reconcile it before starting another attempt."
    : basket.status === "partial" ? "Only part of this basket is recorded. Review the exposure before continuing."
    : basket.status === "stopped" ? "This basket is stopped. Review the recorded holdings and recovery options."
    : section === "ready_to_claim" ? "A verified basket holding is eligible for a full-wallet market claim."
    : section === "complete" ? "All three markets are settled and the matched wallet holdings are zero."
    : basket.status === "complete" ? "All three legs are recorded. Settlement or claims may still be pending."
    : "Continue with the next basket step.";
  return (
    <li className="rounded-2xl border border-line bg-slip p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3"><div className="min-w-0"><p className="text-xs uppercase tracking-wider text-rule">{sectionLabels[section]} · {(basket.strategy ?? "no").toUpperCase()}</p><h4 className="mt-1 break-words text-lg font-medium">{basket.groupName || "Market name unavailable"}</h4><p className="mt-1 text-xs text-muted">{basket.createdAtUnix && basket.createdAtUnix > 0 ? `Created ${new Date(basket.createdAtUnix * 1000).toLocaleDateString()}` : "Creation date unavailable"} · {basket.groupAddress.slice(0, 5)}…{basket.groupAddress.slice(-5)}</p></div><p className="shrink-0 font-mono text-sm">{musdc(basket.budgetMicro) ?? "—"} mUSDC</p></div>
      <p className="mt-3 text-sm leading-6 text-muted">{description}</p>
      {reconciled !== null ? <div className="mt-4"><div className="flex justify-between text-xs"><span>Legs reconciled</span><span className="font-mono">{reconciled} / 3</span></div><ol className="mt-2 grid grid-cols-3 gap-2">{basket.basket!.legs.map((leg, index) => { const market = markets.find(row => row.market === leg.address); return <li key={leg.address} className="min-w-0 rounded-xl border border-line p-2 text-xs"><p className="truncate font-medium">{market?.label ?? `Leg ${index + 1}`}</p><p className="mt-1 text-muted">{leg.status.replaceAll("_", " ")}</p></li>; })}</ol></div> : null}
      <div className="mt-4 flex flex-wrap gap-x-4 gap-y-2">{claims.map(market => market.group && market.legIndex !== null ? <Link key={market.market} href={`/settle?group=${market.group}&market=${market.market}&leg=${market.legIndex}`} className="text-sm text-rule">Claim {market.label} →</Link> : null)}<Link href={`/progress?id=${basket.id}&group=${basket.groupAddress}`} className="text-sm font-medium text-rule">{basket.status === "pending" ? "Reconcile basket →" : section === "needs_recovery" ? "Review recovery →" : "Open basket →"}</Link></div>
      {section === "open" && basket.status === "complete" && !basket.basket?.stopped && basket.version !== null ? <BasketExitEstimate id={basket.id} version={basket.version} /> : null}
    </li>
  );
}

function MarketRow({ market, onImport }: { market: PortfolioPosition; onImport: () => void }) {
  const realized = market.recordedRealizedResult?.amount ?? null;
  return (
    <li className="rounded-2xl border border-line bg-slip p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="min-w-0 truncate text-lg">{market.groupName ?? market.label}</h2>
        <p className="font-mono text-[11px] text-muted">{market.settlementStatus}</p>
      </div>
      <dl className="mt-3 grid gap-3 sm:grid-cols-2">
        <div><dt className="text-sm text-muted">Realized</dt><dd className="font-mono">{signedMusdc(realized) ?? "—"}</dd></div>
        <div><dt className="text-sm text-muted">Proceeds</dt><dd className="font-mono">{musdc(market.recordedProceeds?.amount ?? null) ?? "—"}</dd></div>
      </dl>
      <ul className="mt-3 space-y-3">
        {market.holdings.map(holding => (
          <li key={holding.mint} className="text-sm">
            <p>{holding.side.toUpperCase()} held {musdc(holding.quantity?.amount) ?? "unavailable"} · Cost basis {musdc(holding.remainingCost?.amount) ?? "unavailable"}</p>
            {holding.quantity && BigInt(holding.quantity.amount) > 0n && market.lifecycle === "active" ? (
              <ExitEstimate market={market.market} mint={holding.mint} />
            ) : null}
          </li>
        ))}
      </ul>
      <p className="mt-2 text-sm text-muted">{realized === null ? "Cost basis stays unknown where the receipts do not explain it." : "Realized stays ink. It is not the protected quote."}</p>
      <ImportReceipts market={market.market} onImport={onImport} />
      {market.group && market.legIndex !== null ? <Link href={`/settle?group=${market.group}&market=${market.market}&leg=${market.legIndex}`} className="mt-3 inline-block text-sm text-rule">Settlement</Link> : null}
    </li>
  );
}



function ImportReceipts({ market, onImport }: { market: string; onImport: () => void }) {
  const { wallet } = useLiveWallet();
  const begin = useActionScope();
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function load(mode: "recent" | "older") {
    const configured = backendUrl();
    if (!configured.ok || !wallet.session || busy) return;
    const signal = begin();
    setBusy(true);
    try {
      const result = await requestWalletPortfolio({ backend: configured.origin, wallet: wallet.session.publicKey, market,
        mode, signal, browser: wallet.session.kind !== "guest", sign: wallet.signReadMessage });
      if (!signal.aborted) {
        setMessage(result.knownSourcesExhausted ? "Known history sources checked." : "Checked one receipt batch. More history may be available.");
        onImport();
      }
    } catch (error) {
      if (!signal.aborted) setMessage(error instanceof Error ? error.message : "Receipt import failed.");
    } finally { if (!signal.aborted) setBusy(false); }
  }
  return <div className="mt-3 flex flex-wrap gap-3 text-xs">
    <button type="button" className="text-rule" disabled={busy} onClick={() => void load("recent")}>Import recent receipts</button>
    <button type="button" className="text-rule" disabled={busy} onClick={() => void load("older")}>Import older receipts</button>
    {message ? <p role="status">{message}</p> : null}
  </div>;
}

function ExitEstimate({ market, mint }: { market: string; mint: string }) {
  const { wallet, matches } = useLiveWallet();
  const beginAction = useActionScope();
  const [estimate, setEstimate] = useState<WalletExitEstimate | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const expired = useQuoteClock(estimate?.status === "simulated" ? estimate.validUntilUnix : null);
  const read = async () => {
    const configured = backendUrl();
    if (!configured.ok || !wallet.session || busy) return;
    const signal = beginAction();
    const { publicKey, kind } = wallet.session;
    setError(null);
    setEstimate(null);
    setBusy(true);
    try {
      setEstimate(await readWalletExitEstimate({
        backend: configured.origin, wallet: publicKey, signal, isCurrent: matches(publicKey, kind), browser: kind !== "guest", sign: wallet.signReadMessage,
      }, { market, mint }));
    } catch (cause) {
      if (!signal.aborted) setError(cause instanceof Error ? cause.message : "Exit estimate unavailable.");
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  };
  return (
    <div>
      <button type="button" className="text-rule" disabled={busy} onClick={() => void read()}>{busy ? "Reading estimate" : "Estimate exit"}</button>
      {error || estimate?.status === "unavailable" ? <p>{error ?? (estimate?.status === "unavailable" ? estimate.reason : null)}</p> : null}
      {estimate?.status === "simulated" ? <p>{expired ? "Exit estimate expired." : (
        <>Simulated proceeds {musdc(estimate.simulatedProceeds.amount)} mUSDC · Network fee {sol(estimate.networkFeeLamports)} SOL</>
      )}</p> : null}
    </div>
  );
}

function BasketExitEstimate({ id, version }: { id: string; version: number }) {
  const { wallet, matches } = useLiveWallet();
  const beginAction = useActionScope();
  const [estimate, setEstimate] = useState<Awaited<ReturnType<typeof readBasketExitEstimate>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const expired = useQuoteClock(estimate ? estimate.expiresAtMs / 1000 : null);
  const read = async () => {
    const configured = backendUrl();
    if (!configured.ok || !wallet.session || busy) return;
    const signal = beginAction();
    const { publicKey, kind } = wallet.session;
    setBusy(true);
    setError(null);
    setEstimate(null);
    try {
      setEstimate(await readBasketExitEstimate({
        backend: configured.origin, wallet: publicKey, signal,
        isCurrent: matches(publicKey, kind), browser: kind !== "guest", sign: wallet.signBasketMessage,
      }, id, version));
    } catch (cause) {
      if (!signal.aborted) setError(cause instanceof Error ? cause.message : "Basket exit estimate unavailable.");
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  };
  return <div className="mt-3 text-sm">
    <button type="button" className="text-rule" disabled={busy} onClick={() => void read()}>{busy ? "Simulating basket exit" : "Estimate basket exit"}</button>
    {error ? <p role="status" className="mt-2 text-muted">{error}</p> : null}
    {estimate ? <p role="status" className="mt-2 text-muted">{expired ? "Basket exit estimate expired." :
      <>Minimum proceeds {musdc(estimate.minimumProceedsMicro)} mUSDC · Simulated proceeds {musdc(estimate.simulatedProceedsMicro)} mUSDC · Network fee {sol(estimate.networkFeeLamports)} SOL<br />If held: minimum normal payout {musdc(estimate.minimumIfHeldMicro) ?? "unavailable"} · cancellation payout {musdc(estimate.cancelledIfHeldMicro) ?? "unavailable"} mUSDC</>}</p> : null}
  </div>;
}
