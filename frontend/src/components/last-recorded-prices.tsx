"use client";

import { signedDriftPpm, type HistoricalClosePrices } from "@paritypilot/domain";
import { outcomeClass, ParityBar, ParityLegend, pricePoints } from "@/components/parity-bar";
import { useLoad } from "@/lib/load";
import { backendUrl } from "@/lib/backend";
import { yesPercent } from "@/lib/money";
import { yesSumLabel } from "@/lib/parity";
import { formatUtcDateTime, isoFromUnix } from "@/lib/time";
import { readLastRecordedPrices } from "@/scanner/client";

/**
 * The last prices recorded for a market, with the time they were observed. They are a record, never a live quote,
 * so the bar is drawn flat (no profit colour). `winningLeg` and `cancelled` add the result to each outcome when known.
 */
export function LastRecordedPrices({ group, closed = true, compact = false, initial, winningLeg = null, cancelled = false }: {
  group: string; closed?: boolean; compact?: boolean; initial?: HistoricalClosePrices; winningLeg?: number | null; cancelled?: boolean;
}) {
  const configured = backendUrl();
  const prices = useLoad(initial ? null : configured.ok ? group : null, signal => {
    if (!configured.ok) throw new Error(configured.reason);
    return readLastRecordedPrices({ backend: configured.origin, group, signal });
  });
  const record = initial?.price ?? (prices.phase === "ready" ? prices.data.price : null);
  const loaded = initial !== undefined || prices.phase === "ready";
  const outcomes = record ? record.outcomeLabels.map((name, index) => ({ name, price: record.yesPrices[index] ?? null })) : [];
  const heading = closed ? "Last recorded prices before trading closed" : "Last recorded outcome prices";

  if (!loaded && (prices.phase === "loading" || prices.phase === "idle")) {
    return <section className={compact ? "mt-last" : "card gapcard"}><div className="skel" aria-hidden="true"><i /><i style={{ height: compact ? 14 : 46 }} /></div><p className="sr-only" role="status">Loading recorded prices…</p></section>;
  }
  if (prices.phase === "error") return <section className={compact ? "mt-last" : "card gapcard"}><p className="mt-note" role="status">Recorded prices could not be loaded.</p></section>;
  if (!record) return <section className={compact ? "mt-last" : "card gapcard"}><p className="mt-note">No recorded prices are available for this market.</p></section>;

  const observed = <time dateTime={isoFromUnix(record.observedAtUnix)}>Observed {formatUtcDateTime(record.observedAtUnix)}</time>;
  if (compact) {
    return (
      <section className="mt-last">
        <p className="mt-last-head"><span>{heading}{closed ? " (not a closing price)" : ""}</span>{observed}</p>
        <ParityBar size="sm" flat outcomes={outcomes} />
        <ParityLegend outcomes={outcomes} />
      </section>
    );
  }
  return (
    <section aria-label={heading}>
      <div className="card gapcard">
        <div className="gapcard-top">
          <div><div className="lab">{closed ? "Last recorded sum before trading closed" : "Last recorded sum of the three YES prices"}</div><div className="big fig">{yesSumLabel(signedDriftPpm(record.yesPrices))}</div></div>
          <p className="say">{closed ? "Trading has ended. These are the last prices recorded before it closed, not a closing price and not a live quote. " : "These are recorded prices, not a live quote. "}{observed}.</p>
        </div>
        <ParityBar size="lg" labels flat outcomes={outcomes} />
      </div>
      <div className="outs">
        {outcomes.map((outcome, index) => (
          <div key={`${outcome.name}-${index}`} className={`card out ${outcomeClass(index)}`}>
            <div className="out-name"><i className="dot" />{outcome.name}</div>
            <div className="out-price"><b className="fig" title={`${yesPercent(outcome.price ?? Number.NaN) ?? "—"}%`}>{pricePoints(outcome.price)}¢</b><span>last YES price</span></div>
            {cancelled ? <div className="out-foot"><span className="chip warn">Cancelled</span></div>
              : winningLeg !== null ? <div className="out-foot"><span className={`chip${winningLeg === index ? " good" : ""}`}>{winningLeg === index ? "Won" : "Did not win"}</span></div> : null}
          </div>
        ))}
      </div>
    </section>
  );
}
