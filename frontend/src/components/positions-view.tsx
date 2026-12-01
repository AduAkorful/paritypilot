"use client";

import Link from "next/link";
import { useState } from "react";
import type { PortfolioBasket, PortfolioPosition, WalletExitEstimate } from "@paritypilot/domain";
import { Shell } from "@/components/shell";
import { useLiveWallet } from "@/lib/live-session";
import { backendUrl } from "@/lib/backend";
import { musdc, signedMusdc, sol } from "@/lib/money";
import { usePurpose } from "@/lib/purpose";
import { useActionScope } from "@/lib/action-scope";
import { useQuoteClock } from "@/lib/quote-clock";
import { requestWalletPortfolio } from "@/wallet/read-auth";
import { readWalletExitEstimate, readWalletPositions } from "@/wallet/portfolio-client";

const action = "inline-block rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper";

export function PositionsView() {
  const { wallet } = useLiveWallet();
  return <PositionPages key={`${wallet.session?.kind}:${wallet.session?.publicKey}`} />;
}

function PositionPages() {
  const [marketCursor, setMarketCursor] = useState<string>();
  const [basketCursor, setBasketCursor] = useState<string>();
  const [refresh, setRefresh] = useState(0);
  const positions = usePurpose("portfolio", `positions:${refresh}:${marketCursor ?? ""}:${basketCursor ?? ""}`,
    session => readWalletPositions(session, { marketCursor, basketCursor }));
  const page = positions.state.phase === "ready" ? positions.state.data : null;
  return (
    <Shell current="Positions" step="basket">
      {positions.message ? <Gate message={positions.message} onSign={positions.signIn} /> : null}
      {positions.state.phase === "loading" ? <p className="text-sm text-muted">Reading positions.</p> : null}
      {positions.state.phase === "error" ? <p className="max-w-xl text-sm text-held">{positions.state.message}</p> : null}
      {positions.state.phase === "ready" && positions.state.data.markets.length === 0 && positions.state.data.baskets.length === 0 ? <Empty /> : null}
      {positions.state.phase === "ready" && (positions.state.data.markets.length > 0 || positions.state.data.baskets.length > 0) ? (
        <div className="max-w-xl">
          <h1 className="text-3xl font-medium tracking-tight">This wallet</h1>
          <p className="mt-2 text-sm text-muted">Each basket is separate. There is no wallet-wide total.</p>
          <ul className="mt-6">
            {positions.state.data.baskets.map((basket) => <BasketRow key={basket.id} basket={basket} />)}
          </ul>
          <ul className="mt-4">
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
      <p className="font-mono text-6xl tracking-tight text-muted">Empty</p>
      <h1 className="mt-4 text-3xl font-medium tracking-tight">Your basket</h1>
      <p className="mt-3 max-w-md text-sm leading-6 text-muted">It shows up here after a basket is recorded and its legs reconcile. An empty read is not a surplus of zero.</p>
      <Link href="/scanner" className={`mt-6 ${action}`}>Choose a market</Link>
    </section>
  );
}

function Gate({ message, onSign }: { message: string; onSign: () => void }) {
  return (
    <section className="max-w-xl">
      <h1 className="text-3xl font-medium tracking-tight">Your basket</h1>
      <p className="mt-3 text-sm text-muted">{message}</p>
      {message === "This read needs your signature." ? <button type="button" className={`mt-6 ${action}`} onClick={onSign}>Sign the portfolio read</button> : <Link href="/wallet?from=/positions" className={`mt-6 ${action}`}>Open a wallet</Link>}
    </section>
  );
}

function BasketRow({ basket }: { basket: PortfolioBasket }) {
  return (
    <li className="border-t border-line py-3">
      <Link href={basket.groupAddress ? `/progress?id=${basket.id}&group=${basket.groupAddress}` : "/progress"} className="flex items-baseline justify-between gap-4">
        <span className="min-w-0 truncate">{basket.status}</span>
        <span className="shrink-0 font-mono text-sm">{musdc(basket.budgetMicro) ?? "—"}</span>
      </Link>
    </li>
  );
}

function MarketRow({ market, onImport }: { market: PortfolioPosition; onImport: () => void }) {
  const realized = market.recordedRealizedResult?.amount ?? null;
  return (
    <li className="border-t border-line py-4">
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
        mode, signal, sign: wallet.signReadMessage });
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
        backend: configured.origin, wallet: publicKey, signal, isCurrent: matches(publicKey, kind), sign: wallet.signReadMessage,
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
