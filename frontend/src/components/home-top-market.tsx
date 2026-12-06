"use client";

import Link from "next/link";
import { Fragment, useEffect, useRef, useState } from "react";
import { DEFAULT_BUDGET_MICRO, type ScannerRow } from "@paritypilot/domain";
import { driftOf, gapWords, outcomesOf } from "@/components/markets-shared";
import { ParityBar, outcomeClass, pricePoints, type ParityOutcome } from "@/components/parity-bar";
import { backendUrl } from "@/lib/backend";
import { widestGap } from "@/lib/board-order";
import { glossary } from "@/lib/glossary";
import { useLoad } from "@/lib/load";
import { signedUsdMicro, usdMicro } from "@/lib/money";
import { yesSumLabel } from "@/lib/parity";
import { useQuoteClock } from "@/lib/quote-clock";
import { formatUtcTime, isoFromUnix } from "@/lib/time";
import { readScannerCatalog } from "@/scanner/client";

type TopMarket = { row: ScannerRow | null; connection: "current" | "stale" | "unavailable" };

// Shown only beside an "Example" label when there is no live market to show. These are not market prices.
const EXAMPLE_OUTCOMES: ParityOutcome[] = [
  { name: "Outcome A", price: 0.41 },
  { name: "Outcome B", price: 0.33 },
  { name: "Outcome C", price: 0.30 },
];

// A quote is shown as current for 15 seconds from when it was observed and can be several seconds old on
// arrival, so the panel asks again well inside that window. The server answers from its last price pass.
const REFRESH_MS = 5_000;
const RECENT_QUOTE_SECONDS = 60;

/** The widest gap right now from the same catalog the Markets board reads, refreshed in place. */
export function HomeTopMarket() {
  const configured = backendUrl();
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => { if (document.visibilityState === "visible") setTick(value => value + 1); }, REFRESH_MS);
    return () => clearInterval(timer);
  }, []);
  const top = useLoad<TopMarket>(configured.ok ? "home-top-market" : null, async signal => {
    if (!configured.ok) throw new Error(configured.reason);
    const catalog = await readScannerCatalog({ backend: configured.origin, budgetMicro: DEFAULT_BUDGET_MICRO, strategy: "both", signal });
    // A late price pass is reported as not current. Failing here keeps the last panel on screen, marked expired,
    // instead of swapping a real market for the example; only a first load with no data shows the example.
    if (catalog.connection !== "current") throw new Error("Live prices are not current.");
    // A market whose prices stopped being refreshed can still be listed; it is not "right now".
    const priced = catalog.groups.filter(row => row.quotedAtUnix !== null && row.quotedAtUnix !== undefined && catalog.asOfUnix - row.quotedAtUnix <= RECENT_QUOTE_SECONDS);
    return { row: widestGap(priced), connection: catalog.connection };
  }, tick, undefined, { keepDataOnError: true });
  const marketsHref = `/scanner?budget=${DEFAULT_BUDGET_MICRO}&strategy=both`;
  return (
    <section className="card live rise" style={{ "--i": 2 } as React.CSSProperties} aria-labelledby="home-top-title" aria-live="polite">
      {!configured.ok || top.phase === "error" || (top.phase === "ready" && top.data.connection !== "current") ? (
        <Fallback title="Live prices are unavailable right now" body="The Markets page lists every market and retries on its own." href={marketsHref} />
      ) : top.phase !== "ready" ? (
        <div role="status">
          <div className="live-head"><strong id="home-top-title">Finding the widest gap…</strong><span className="muted">Reading live Devnet quotes</span></div>
          <div className="skel" aria-hidden="true">
            <i style={{ height: 44, maxWidth: 360, marginTop: 22 }} />
            <i style={{ height: 46, marginTop: 34 }} />
            <i style={{ height: 78, marginTop: 28, borderRadius: 10 }} />
          </div>
        </div>
      ) : top.data.row === null ? (
        <Fallback title="No market has a live price right now" body="The widest gap appears here as soon as an open market is priced." href={marketsHref} />
      ) : <Ready row={top.data.row} onExpired={() => setTick(value => value + 1)} />}
    </section>
  );
}

function Equation({ outcomes }: { outcomes: readonly ParityOutcome[] }) {
  const prices = outcomes.map(outcome => outcome.price);
  const drift = prices.every((price): price is number => price !== null) ? driftOf(prices) : null;
  if (drift === null) return null;
  const words = gapWords(drift);
  return (
    <div className="equation fig" role="img" aria-label={`${outcomes.map(outcome => `${outcome.name} ${pricePoints(outcome.price)}`).join(" plus ")} equals ${yesSumLabel(drift)}, ${words}${words === "at 100%" ? "" : " 100%"}.`}>
      {outcomes.map((outcome, index) => (
        <Fragment key={`${outcome.name}-${index}`}>
          {index ? <span className="op" aria-hidden="true">+</span> : null}
          <span className={`term ${outcomeClass(index)}`} aria-hidden="true">{pricePoints(outcome.price)}</span>
        </Fragment>
      ))}
      <span className="op" aria-hidden="true">=</span>
      <span className="total" aria-hidden="true">{yesSumLabel(drift)}<small>{words}{words === "at 100%" ? "" : " 100%"}</small></span>
    </div>
  );
}

/** No live market to show: say why, and explain the idea with a bar that is plainly marked as an example. */
function Fallback({ title, body, href }: { title: string; body: string; href: string }) {
  return <>
    <div className="live-head"><strong>What a gap looks like</strong><span className="chip">Example, not a live market</span></div>
    <Equation outcomes={EXAMPLE_OUTCOMES} />
    <ParityBar outcomes={EXAMPLE_OUTCOMES} size="lg" labels />
    <div className="ha-live-msg">
      <h2 id="home-top-title">{title}</h2>
      <p>{body}</p>
      <Link href={href} className="btn btn-primary btn-sm">Browse markets <span aria-hidden="true">→</span></Link>
    </div>
  </>;
}

function Ready({ row, onExpired }: { row: ScannerRow; onExpired: () => void }) {
  const expired = useQuoteClock(row.quoteValidUntilUnix);
  // Ask for a current quote once per expiry instead of waiting for the next timed refresh.
  const expiredRef = useRef(onExpired);
  useEffect(() => { expiredRef.current = onExpired; });
  useEffect(() => { if (expired) expiredRef.current(); }, [expired, row.quoteValidUntilUnix]);
  const side = row.strategy ?? "no";
  const observedAt = row.quotedAtUnix ?? row.observedAtUnix;
  const outcomes = outcomesOf(row.outcomeLabels, row.yesPrices);
  const optimistic = signedUsdMicro(row.optimisticSurplusMicro);
  const amount = usdMicro(row.budgetMicro ?? DEFAULT_BUDGET_MICRO);
  const pays = row.protectedSurplusMicro !== null && row.protectedSurplusMicro !== undefined && BigInt(row.protectedSurplusMicro) > 0n;
  const marketHref = `/market/${row.groupAddress}?budget=${row.budgetMicro ?? DEFAULT_BUDGET_MICRO}&strategy=${side}`;
  const head = <>
    <div className="live-head">
      <span className="ha-live-kicker">Widest gap right now</span>
      {expired ? <span className="chip warn">Quote expired</span> : <span className="pulse-dot">Live prices</span>}
    </div>
    <strong id="home-top-title" className="ha-live-name">{row.name}</strong>
    <Equation outcomes={outcomes} />
    <ParityBar outcomes={outcomes} size="lg" labels flat={expired} />
  </>;
  // The widest gap is not always wide enough: fees and price impact can take all of it at this amount.
  if (!pays) return <div>
    {head}
    <div className="ha-live-msg">
      <p>At {amount}, fees and price impact take more than this gap gives back, so no basket qualifies here right now. This panel updates as the prices move.</p>
      <p>Each outcome can still be backed by the cheaper of two ways, priced after fees.</p>
      <Link href={marketHref} className="btn btn-primary btn-sm">See this market&rsquo;s outcome prices</Link>
    </div>
  </div>;
  return <div className={expired ? "ha-expired" : undefined}>
    {head}
    <div className="result">
      <div><span>{side.toUpperCase()} basket, you pay</span><b className="fig">{usdMicro(row.spendMicro ?? row.budgetMicro) ?? "—"}</b></div>
      <span className="arrow" aria-hidden="true">→</span>
      <div><span>You get back at least</span><b className={`fig${expired ? "" : " profit"}`}>{usdMicro(row.protectedPayoutMicro) ?? "—"}</b></div>
    </div>
    <p className="ha-live-edge">
      <span title={glossary.protectedSurplus}>Minimum profit on {amount} <b className={`num${expired ? "" : " profit"}`}>{signedUsdMicro(row.protectedSurplusMicro) ?? "—"}</b></span>
      {optimistic ? <span title={glossary.optimisticSurplus}>up to <b className="num">{optimistic}</b></span> : null}
    </p>
    <div className="live-foot">
      <span>
        {expired ? "That quote has expired. Open the market for a current one." : "Whichever outcome wins, if the market resolves normally. Fees included."}
        {observedAt !== null ? <> Quote observed <time dateTime={isoFromUnix(observedAt)}>{formatUtcTime(observedAt, true)}</time>.</> : null}
        {" "}<Link href={`/scanner?budget=${row.budgetMicro ?? DEFAULT_BUDGET_MICRO}&strategy=both`} className="ha-link">All markets</Link>
      </span>
      <Link href={marketHref} className="btn btn-primary btn-sm">Open market</Link>
    </div>
  </div>;
}
