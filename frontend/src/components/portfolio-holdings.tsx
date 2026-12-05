"use client";

import Link from "next/link";
import { useState } from "react";
import type { PortfolioPosition, WalletExitEstimate } from "@paritypilot/domain";
import { useLiveWallet } from "@/lib/live-session";
import { backendUrl } from "@/lib/backend";
import { shares, signedUsdMicro, sol, usdMicro } from "@/lib/money";
import { useActionScope } from "@/lib/action-scope";
import { useQuoteClock } from "@/lib/quote-clock";
import { requestWalletPortfolio } from "@/wallet/read-auth";
import { readBasketExitEstimate } from "@/wallet/basket-client";
import { readWalletExitEstimate } from "@/wallet/portfolio-client";

const settlementWords: Record<PortfolioPosition["settlementStatus"], string> = {
  data_unavailable: "Data unavailable",
  stale: "Data is out of date",
  inconsistent: "Records do not agree",
  pending_resolution: "Waiting for the result",
  pending_finalization: "Result being finalized",
  claim_submitted: "Claim sent",
  claim_unknown: "Claim status unknown",
  claim_candidate: "Payout ready",
  no_winning_balance: "Nothing to collect",
  already_claimed: "Collected",
};

export function settlementLabel(status: PortfolioPosition["settlementStatus"]): string {
  return settlementWords[status] ?? status.replaceAll("_", " ");
}

/** One outcome market this wallet holds shares on, with its receipt tools. Wallet-level, not tied to one basket. */
export function MarketHolding({ market, onImport }: { market: PortfolioPosition; onImport: () => void }) {
  const realized = market.recordedRealizedResult?.amount ?? null;
  return (
    <li className="pf-hold">
      <div className="pf-hold-head">
        <h3>{market.groupName ?? market.label}</h3>
        <span className="chip">{settlementLabel(market.settlementStatus)}</span>
      </div>
      {market.groupName && market.label !== market.groupName ? <p className="pf-fine">{market.label}</p> : null}
      <dl className="pf-pairs">
        <div><dt>Realized result</dt><dd className="num">{signedUsdMicro(realized) ?? "—"}</dd></div>
        <div><dt>Recorded proceeds</dt><dd className="num">{usdMicro(market.recordedProceeds?.amount) ?? "—"}</dd></div>
      </dl>
      <ul className="pf-lines">
        {market.holdings.map(holding => (
          <li key={holding.mint}>
            <p><b>{holding.side.toUpperCase()}</b> · {shares(holding.quantity?.amount) ?? "unavailable"} shares held · Remaining cost {usdMicro(holding.remainingCost?.amount) ?? "unavailable"}</p>
            {holding.quantity && BigInt(holding.quantity.amount) > 0n && market.lifecycle === "active" ? (
              <ExitEstimate market={market.market} mint={holding.mint} />
            ) : null}
          </li>
        ))}
      </ul>
      <p className="pf-fine">Devnet · {realized === null ? "Cost basis stays unknown where receipts do not explain it." : "Verified realized result from recorded receipts."}</p>
      <ImportReceipts market={market.market} onImport={onImport} />
      {market.group && market.legIndex !== null ? <Link href={`/settle?group=${market.group}&market=${market.market}&leg=${market.legIndex}`} className="pf-tool">Open settlement for this outcome</Link> : null}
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
  return <div className="pf-tools">
    <button type="button" className="pf-tool" disabled={busy} onClick={() => void load("recent")}>Import recent receipts</button>
    <button type="button" className="pf-tool" disabled={busy} onClick={() => void load("older")}>Import older receipts</button>
    {message ? <p role="status" className="pf-fine">{message}</p> : null}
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
    <div className="pf-tools">
      <button type="button" className="pf-tool" disabled={busy} onClick={() => void read()}>{busy ? "Reading estimate…" : "Estimate what selling returns"}</button>
      {error || estimate?.status === "unavailable" ? <p role="status" className="pf-fine">{error ?? (estimate?.status === "unavailable" ? estimate.reason : null)}</p> : null}
      {estimate?.status === "simulated" ? <p role="status" className="pf-fine">{expired ? "Exit estimate expired." : (
        <>Simulated proceeds <span className="num">{usdMicro(estimate.simulatedProceeds.amount)}</span> · Network fee <span className="num">{sol(estimate.networkFeeLamports)} SOL</span></>
      )}</p> : null}
    </div>
  );
}

/** Simulates selling a whole, fully bought basket. Reads only; selling itself happens on the basket page. */
export function BasketExitEstimate({ id, version }: { id: string; version: number }) {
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
  return <div className="pf-tools">
    <button type="button" className="pf-tool" disabled={busy} onClick={() => void read()}>{busy ? "Simulating a sale…" : "Estimate what selling now returns"}</button>
    {error ? <p role="status" className="pf-fine">{error}</p> : null}
    {estimate ? (expired ? <p role="status" className="pf-fine">Basket exit estimate expired.</p> : (
      <dl role="status" className="pf-pairs">
        <div><dt>Minimum proceeds</dt><dd className="num">{usdMicro(estimate.minimumProceedsMicro)}</dd></div>
        <div><dt>Simulated proceeds</dt><dd className="num">{usdMicro(estimate.simulatedProceedsMicro)}</dd></div>
        <div><dt>Network fee</dt><dd className="num">{sol(estimate.networkFeeLamports)} SOL</dd></div>
        <div><dt>Minimum payout if you hold</dt><dd className="num">{estimate.minimumIfHeldMicro === null ? "unavailable" : usdMicro(estimate.minimumIfHeldMicro)}</dd></div>
        <div><dt>Payout if the market is cancelled</dt><dd className="num">{estimate.cancelledIfHeldMicro === null ? "unavailable" : usdMicro(estimate.cancelledIfHeldMicro)}</dd></div>
      </dl>
    )) : null}
  </div>;
}
