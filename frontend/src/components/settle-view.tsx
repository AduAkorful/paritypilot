"use client";

import { readMarketAvailability } from "@/wallet/market-availability";
import { useLoad } from "@/lib/load";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { summarizeClaimAllocations, type WalletMarketSelection, type WalletSettlement } from "@paritypilot/domain";
import { Shell } from "@/components/shell";
import { useAppWallet } from "@/components/providers";
import { backendUrl } from "@/lib/backend";
import { musdc, signedMusdc, sol } from "@/lib/money";
import { useActionScope } from "@/lib/action-scope";
import { useQuoteClock } from "@/lib/quote-clock";
import { usePurpose } from "@/lib/purpose";
import { authorizeDevnetClaim, prepareDevnetClaim, reconcileDevnetClaim } from "@/wallet/settlement-claims";
import { readWalletSettlement } from "@/wallet/settlement-auth";

const action = "rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper";

export function SettleView() {
  const params = useSearchParams();
  const group = params.get("group");
  const market = params.get("market");
  const legParam = params.get("leg");
  const legIndex: 0 | 1 | 2 | null = legParam === "0" ? 0 : legParam === "1" ? 1 : legParam === "2" ? 2 : null;
  const [nonce, setNonce] = useState(0);
  const selection: WalletMarketSelection | null = group && market && legIndex !== null ? { group, market, legIndex } : null;
  const settlement = usePurpose("settlement", selection ? `${group}:${market}:${legIndex}:${nonce}` : null, (session) => {
    if (!selection) return Promise.reject(new Error("Choose a market from the basket."));
    return readWalletSettlement(session, selection);
  });
  return (
    <Shell current="Positions" step="basket">
      <div className="max-w-xl">
        {!selection ? (
          <>
            <h1 className="text-4xl font-medium tracking-tight">Choose a leg</h1>
            <p className="mt-3 text-sm text-muted">Settlement is one market at a time. One claim covers that wallet’s full YES and NO there.</p>
            <Link href="/positions" className={`${action} mt-6 inline-block`}>Back to the basket</Link>
          </>
        ) : null}
        {settlement.message ? <p className="mt-3 text-sm text-muted">{settlement.message}</p> : null}
        {settlement.state.phase === "loading" ? <p className="text-sm text-muted">Reading settlement.</p> : null}
        {settlement.state.phase === "error" ? <p className="text-sm text-held">{settlement.state.message}</p> : null}
        {settlement.state.phase === "ready" && selection ? <Claim key={`${settlement.state.data.wallet}:${group}:${market}:${legIndex}`} result={settlement.state.data} target={selection} onChange={() => setNonce((value) => value + 1)} /> : null}
      </div>
    </Shell>
  );
}

function Claim({ result, target, onChange }: { result: WalletSettlement; target: { group: string; market: string; legIndex: 0 | 1 | 2 }; onChange: () => void }) {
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
      setError(cause instanceof Error ? cause.message : "The claim was not prepared.");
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
      setError(cause instanceof Error ? cause.message : "Check the recorded claim before trying again.");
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
      setError(cause instanceof Error ? cause.message : "The claim was not reconciled.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <h1 className="text-4xl font-medium tracking-tight">{result.status === "data_unavailable" ? "Settlement is unavailable" : result.status.replaceAll("_", " ")}</h1>
      {claim && claim.estimatedClaim ? <p className="mt-6 break-all font-mono text-4xl tracking-tight sm:text-5xl">{musdc(claim.estimatedClaim.amount)}</p> : <p className="mt-6 font-mono text-4xl text-muted">—</p>}
      <p className="mt-2 text-sm text-muted">{result.claimBlockers.length > 0 ? result.claimBlockers.join(", ") : "One claim settles this wallet’s full YES and NO balance on this market. Proceeds are allocated across baskets in acquisition order."}</p>
      {claim?.claimAttempt ? <p className="mt-3 text-sm">Recorded claim · {claim.claimAttempt.state.replaceAll("_", " ")}</p> : null}
      {receipt ? <ClaimReceipt receipt={receipt} /> : null}
      {prepared ? (
        <dl className="mt-6 space-y-2 rounded-2xl border border-line bg-slip p-5 font-mono text-sm">
          <div className="flex justify-between gap-4"><dt className="text-muted">YES burned</dt><dd>{musdc(prepared.preview.yesBurnMicro) ?? "—"}</dd></div>
          <div className="flex justify-between gap-4"><dt className="text-muted">NO burned</dt><dd>{musdc(prepared.preview.noBurnMicro) ?? "—"}</dd></div>
          <div className="flex justify-between gap-4"><dt className="text-muted">Collateral proceeds</dt><dd>{musdc(prepared.preview.collateralMicro) ?? "—"} mUSDC</dd></div>
          <div className="flex justify-between gap-4"><dt className="text-muted">Network fee</dt><dd>{sol(prepared.preview.networkFeeLamports) ?? "Unavailable"} SOL</dd></div>
        </dl>
      ) : null}
      <div className="mt-6 flex flex-wrap gap-2">
        {canClaim && !prepared ? <button type="button" className={action} disabled={busy} onClick={() => void prepare()}>{busy ? "Preparing…" : "Prepare claim"}</button> : null}
        {prepared && !expired ? <button type="button" className={action} disabled={busy} onClick={() => void sign()}>{busy ? "Waiting for wallet…" : "Sign claim transaction"}</button> : null}
        {prepared ? <button type="button" disabled={busy} onClick={() => setPrepared(null)}>{expired ? "Discard expired quote" : "Discard claim preview"}</button> : null}
        {claim && "claimAttempt" in claim && claim.claimAttempt ? <button type="button" className={action} disabled={busy} onClick={() => void reconcile()}>Reconcile the claim</button> : null}
      </div>
      {policy.phase === "ready" && policy.data.claim.reason ? <p className="mt-3 text-sm text-muted">{policy.data.claim.reason}</p> : null}
      {error ? <p className="mt-4 text-sm text-held">{error}</p> : null}

    </>
  );
}


type ClaimReceiptData = NonNullable<Extract<WalletSettlement, { observedAtUnix: number }>["claimReceipt"]>;

function ClaimReceipt({ receipt }: { receipt: ClaimReceiptData }) {
  const { claim, allocations } = receipt;
  const { cost, realized } = summarizeClaimAllocations(receipt);

  return (
    <section className="mt-6 text-sm">
      <h2>Finalized claim</h2>
      <dl className="space-y-2">
        <div><dt>Wallet collateral received</dt><dd>{musdc(claim.collateralMicro)} mUSDC</dd></div>
        <div><dt>Cost basis</dt><dd>{cost === null ? "Unavailable" : `${musdc(cost)} mUSDC`}</dd></div>
        <div><dt>Realized gain or loss</dt><dd>{realized === null ? "Unavailable" : `${signedMusdc(realized.toString())} mUSDC`}</dd></div>
        <div><dt>Network fee</dt><dd>{sol(receipt.walletFeeLamports)} SOL</dd></div>
      </dl>
      <a className="text-rule" href={`https://explorer.solana.com/tx/${receipt.signature}?cluster=devnet`}>View receipt</a>
      {allocations.length > 0 ? (
        <ul className="mt-3">
          {allocations.map(item => (
            <li key={item.lotId} className="border-t border-line py-2">
              {item.basketId ? <Link className="text-rule" href={`/progress?id=${item.basketId}`}>Basket allocation</Link> : "Wallet allocation"}
              <p>Proceeds {musdc(item.proceeds?.amount) ?? "unavailable"} · Cost {musdc(item.allocatedCost?.amount) ?? "unavailable"} · Realized {signedMusdc(item.collateralResult?.amount) ?? "unavailable"}</p>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
