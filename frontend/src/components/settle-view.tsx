"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { summarizeClaimAllocations, type WalletMarketSelection, type WalletSettlement } from "@paritypilot/domain";
import { outcomeClass } from "@/components/parity-bar";
import { useAppWallet } from "@/components/providers";
import { Shell } from "@/components/shell";
import { WalletDialogButton } from "@/components/wallet-dialog";
import { useActionScope } from "@/lib/action-scope";
import { backendUrl } from "@/lib/backend";
import { useLoad } from "@/lib/load";
import { shares, signedUsdMicro, sol, surplusTone, usdMicro } from "@/lib/money";
import { usePurpose } from "@/lib/purpose";
import { useQuoteClock } from "@/lib/quote-clock";
import { readScannerMarket } from "@/scanner/client";
import { readMarketAvailability } from "@/wallet/market-availability";
import { readWalletSettlement } from "@/wallet/settlement-auth";
import { authorizeDevnetClaim, prepareDevnetClaim, reconcileDevnetClaim } from "@/wallet/settlement-claims";

/** One claim per market leg settles the wallet's whole balance there, whichever baskets it came from. */
export const CLAIM_DISCLOSURE = "One payout per outcome settles this wallet’s full YES and NO balance on that outcome’s market. When several baskets share it, the money is assigned to them in the order they were bought.";

const statusWords: Record<WalletSettlement["status"], string> = {
  data_unavailable: "Settlement is unavailable",
  stale: "Settlement figures are out of date",
  inconsistent: "Settlement figures do not add up",
  pending_resolution: "Waiting for the result",
  pending_finalization: "The result is being finalized",
  claim_submitted: "Payout sent, waiting for confirmation",
  claim_unknown: "Payout status unknown",
  claim_candidate: "Ready to collect",
  no_winning_balance: "Nothing to collect here",
  already_claimed: "Collected",
};

const toneClass = (value: string | null | undefined) => {
  const tone = surplusTone(value);
  return tone === "text-surplus" ? "profit" : tone === "text-short" ? "loss" : "";
};

export function SettleView() {
  const params = useSearchParams();
  const group = params.get("group");
  const market = params.get("market");
  const legParam = params.get("leg");
  const legIndex: number | null = legParam !== null && /^[0-7]$/.test(legParam) ? Number(legParam) : null;
  const selection: WalletMarketSelection | null = group && market && legIndex !== null ? { group, market, legIndex } : null;
  const configured = backendUrl();
  const names = useLoad(configured.ok && selection ? selection.group : null, signal => {
    if (!configured.ok || !selection) return Promise.reject(new Error("Market names are unavailable."));
    return readScannerMarket({ backend: configured.origin, group: selection.group, signal });
  });
  const label = selection && names.phase === "ready" ? names.data.outcomeLabels[selection.legIndex] : undefined;
  return (
    <Shell current="Basket">
      <Link className="crumb" href="/positions">← Portfolio</Link>
      <div className="bx-solo">
        <h1 className="title">{names.phase === "ready" ? names.data.name : "Collect a payout"}</h1>
        <div className="mk-title"><span className="chip">Settlement</span>{label ? <span>{label}</span> : null}<span>Devnet · test funds</span></div>
        {!selection ? (
          <div className="card empty">
            <h3>Choose a basket first</h3>
            <p>Payouts are collected one outcome at a time, from the basket that holds it.</p>
            <Link href="/positions" className="btn btn-primary">Open portfolio</Link>
          </div>
        ) : (
          <div className="card panel">
            <LegClaim target={selection} label={label} index={selection.legIndex} />
          </div>
        )}
      </div>
    </Shell>
  );
}

/** Reads one market leg's settlement for the connected wallet and collects its payout. */
export function LegClaim({ target, label, index, compact = false, onChange }: {
  target: WalletMarketSelection; label?: string; index: number; compact?: boolean; onChange?: () => void;
}) {
  const [nonce, setNonce] = useState(0);
  const settlement = usePurpose("settlement", `${target.group}:${target.market}:${target.legIndex}`, session => readWalletSettlement(session, target), nonce, { keepDataOnError: true });
  const heading = label ? <div className={`bx-claim-head ${outcomeClass(index)}`}><i className="dot" /><b>{label}</b></div> : null;
  return (
    <div className={`bx-claim${compact ? " bx-claim-compact" : ""}`}>
      {heading}
      {settlement.message ? <p className="bx-note" role="status">{settlement.message}</p> : null}
      {settlement.gate === "no_wallet" || settlement.gate === "wrong_network" ? <WalletDialogButton className="btn btn-primary">{settlement.gate === "wrong_network" ? "Switch to Devnet" : "Connect wallet"}</WalletDialogButton> : null}
      {settlement.state.phase === "ready" && settlement.state.refreshError ? <p role="status" className="bx-warn">Update failed, retrying. Showing the last loaded settlement.</p> : null}
      {settlement.state.phase === "loading" ? <div className="skel" aria-busy="true"><i /><i style={{ width: "60%" }} /><span className="sr-only" role="status">Reading settlement.</span></div> : null}
      {settlement.state.phase === "error" ? <p role="alert" className="bx-error">{settlement.state.message}</p> : null}
      {settlement.state.phase === "ready" ? (
        <Claim
          key={`${settlement.state.data.wallet}:${target.group}:${target.market}:${target.legIndex}`}
          result={settlement.state.data} target={target} compact={compact}
          onChange={() => { setNonce(value => value + 1); onChange?.(); }}
        />
      ) : null}
    </div>
  );
}

function Claim({ result, target, compact, onChange }: { result: WalletSettlement; target: WalletMarketSelection; compact: boolean; onChange: () => void }) {
  const wallet = useAppWallet();
  const configured = backendUrl();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [prepared, setPrepared] = useState<Awaited<ReturnType<typeof prepareDevnetClaim>> | null>(null);
  const beginAction = useActionScope();
  const expired = useQuoteClock(prepared ? prepared.preview.expiresAtMs / 1000 : null);
  const policy = useLoad(configured.ok && process.env.NEXT_PUBLIC_HOSTED_DEVNET_EXECUTION === "1" ? target.group : null, signal => {
    if (!configured.ok) throw new Error("Claim policy is unavailable.");
    return readMarketAvailability(configured.origin, target.group, signal);
  });
  const canClaim = result.claimEnabled && (process.env.NEXT_PUBLIC_HOSTED_DEVNET_EXECUTION !== "1" ||
    policy.phase === "ready" && policy.data.claim.enabled);
  const claim = result.observedAtUnix === null ? null : result;
  const receipt = claim?.claimReceipt;
  const prepare = async () => {
    if (!configured.ok || !wallet.session) return;
    setBusy(true);
    setError(null);
    const signal = beginAction();
    try {
      const authorization = await wallet.executionAuthorization(wallet.session, configured.origin, signal);
      setPrepared(await prepareDevnetClaim(authorization.claims, target));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The payout was not prepared.");
    } finally {
      setBusy(false);
    }
  };
  const sign = async () => {
    if (!prepared || expired || Date.now() >= prepared.preview.expiresAtMs || !configured.ok || !wallet.session || busy) return;
    setBusy(true);
    const signal = beginAction();
    try {
      const authorization = await wallet.executionAuthorization(wallet.session, configured.origin, signal);
      await authorizeDevnetClaim(authorization.claims, prepared, authorization.isCurrent, authorization.signTransaction);
      setPrepared(null);
      onChange();
    } catch (cause) {
      setPrepared(null);
      onChange();
      setError(cause instanceof Error ? cause.message : "Check the recorded payout before trying again.");
    } finally {
      setBusy(false);
    }
  };
  const reconcile = async () => {
    const attempt = claim && "claimAttempt" in claim ? claim.claimAttempt : undefined;
    if (!attempt || !configured.ok || !wallet.session) return;
    setBusy(true);
    const signal = beginAction();
    try {
      const authorization = await wallet.executionAuthorization(wallet.session, configured.origin, signal);
      await reconcileDevnetClaim(authorization.claims, attempt.id);
      onChange();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The payout status could not be checked.");
    } finally {
      setBusy(false);
    }
  };
  const estimate = claim?.estimatedClaim ? usdMicro(claim.estimatedClaim.amount) : null;
  return (
    <div className="bx-claim-body" aria-live="polite">
      <div className="bx-claim-top">
        <span className={`chip${result.status === "claim_candidate" || result.status === "already_claimed" ? " good" : result.status === "claim_unknown" || result.status === "stale" || result.status === "inconsistent" ? " warn" : ""}`}>{statusWords[result.status] ?? result.status.replaceAll("_", " ")}</span>
        <b className="fig">{estimate ?? "—"}</b>
      </div>
      {result.status === "no_winning_balance" ? <p className="bx-note">The wallet holds no winning shares on this outcome, so it pays nothing.</p> : result.claimBlockers.length > 0 ? <p className="bx-warn">{result.claimBlockers.map(blocker => blocker.replaceAll("_", " ")).join(", ")}</p> : compact ? null : <p className="bx-note">{CLAIM_DISCLOSURE}</p>}
      {claim?.claimAttempt ? <p className="bx-note">Recorded payout transaction · {claim.claimAttempt.state.replaceAll("_", " ")}</p> : null}
      {receipt ? <ClaimReceipt receipt={receipt} /> : null}
      {prepared ? (
        <dl className="bx-terms">
          <div><dt>YES shares redeemed</dt><dd className="num">{shares(prepared.preview.yesBurnMicro) ?? "—"}</dd></div>
          <div><dt>NO shares redeemed</dt><dd className="num">{shares(prepared.preview.noBurnMicro) ?? "—"}</dd></div>
          <div><dt>You receive</dt><dd className="num">{usdMicro(prepared.preview.collateralMicro)}</dd></div>
          <div><dt>Network fee</dt><dd className="num">{sol(prepared.preview.networkFeeLamports) ?? "Unavailable"} SOL</dd></div>
        </dl>
      ) : null}
      {prepared && expired ? <p className="bx-note" role="status">These payout terms expired. Nothing was sent.</p> : null}
      <div className="bx-actions">
        {canClaim && !prepared ? <button type="button" className="btn btn-buy" disabled={busy} onClick={() => void prepare()}>{busy ? "Preparing…" : `Review payout${estimate ? ` · ${estimate}` : ""}`}</button> : null}
        {prepared && !expired ? <button type="button" className="btn btn-buy" disabled={busy} onClick={() => void sign()}>{busy ? "Waiting for wallet…" : `Collect ${usdMicro(prepared.preview.collateralMicro) ?? "payout"}`}</button> : null}
        {prepared ? <button type="button" className="bx-quiet" disabled={busy} onClick={() => setPrepared(null)}>{expired ? "Discard expired terms" : "Discard these terms"}</button> : null}
        {claim && "claimAttempt" in claim && claim.claimAttempt ? <button type="button" className="btn btn-ghost btn-sm bx-wide" disabled={busy} onClick={() => void reconcile()}>{busy ? "Checking…" : "Check payout status"}</button> : null}
      </div>
      {policy.phase === "ready" && policy.data.claim.reason ? <p className="bx-note">{policy.data.claim.reason}</p> : null}
      {error ? <p role="alert" className="bx-error">{error}</p> : null}
    </div>
  );
}

type ClaimReceiptData = NonNullable<Extract<WalletSettlement, { observedAtUnix: number }>["claimReceipt"]>;

function ClaimReceipt({ receipt }: { receipt: ClaimReceiptData }) {
  const { claim, allocations } = receipt;
  const { cost, realized } = summarizeClaimAllocations(receipt);
  const result = realized === null ? null : realized.toString();

  return (
    <section className="bx-receipt">
      <h4>Confirmed payout</h4>
      <dl className="bx-terms">
        <div><dt>Received</dt><dd className="num">{usdMicro(claim.collateralMicro)}</dd></div>
        <div><dt>Cost of what was redeemed</dt><dd className="num">{cost === null ? "Unavailable" : usdMicro(cost)}</dd></div>
        <div><dt>Result</dt><dd className={`num ${toneClass(result)}`}>{result === null ? "Unavailable" : signedUsdMicro(result)}</dd></div>
        <div><dt>Network fee</dt><dd className="num">{sol(receipt.walletFeeLamports)} SOL</dd></div>
      </dl>
      <a className="rcpt" href={`https://explorer.solana.com/tx/${receipt.signature}?cluster=devnet`} target="_blank" rel="noreferrer">View the transaction<span aria-hidden="true"> ↗</span></a>
      {allocations.length > 0 ? (
        <ul className="bx-alloc">
          {allocations.map(item => (
            <li key={item.lotId}>
              {item.basketId ? <Link className="bx-link" href={`/basket/${item.basketId}`}>Assigned to a basket</Link> : <span>Assigned to the wallet, outside any basket</span>}
              <small>Received {usdMicro(item.proceeds?.amount) ?? "unavailable"} · Cost {usdMicro(item.allocatedCost?.amount) ?? "unavailable"} · Result {signedUsdMicro(item.collateralResult?.amount) ?? "unavailable"}</small>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
