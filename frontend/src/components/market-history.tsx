"use client";

import { useState } from "react";
import { PRESET_BUDGETS_MICRO, signedDriftPpm, type MarketHistoryPoint, type Strategy } from "@paritypilot/domain";
import { HistoryChart } from "@/components/history-chart";
import { outcomeClass, pricePoints } from "@/components/parity-bar";
import { backendUrl } from "@/lib/backend";
import { niceTicks } from "@/lib/chart-axis";
import { useLoad } from "@/lib/load";
import { signedUsdMicro, usdMicro, yesPercent } from "@/lib/money";
import { gapLabel, gapSizeLabel, shareLabel } from "@/lib/parity";
import { formatUtcDateTime, isoFromUnix } from "@/lib/time";
import { readScannerHistory } from "@/scanner/client";

const seriesColors = ["var(--o1)", "var(--o2)", "var(--o3)"] as const;
// The gap chart always shows at least one point either side of 100%, so a quiet market does not look dramatic.
const MIN_GAP_SCALE_POINTS = 1;
const PRICE_TICKS = [0, 0.25, 0.5, 0.75, 1];

type RecordedQuote = NonNullable<MarketHistoryPoint["quote"]>;
type PlotPoint = {
  source: MarketHistoryPoint & { breakBefore: boolean };
  quote: RecordedQuote | undefined;
  prices: [number, number, number] | null;
  driftPpm: number | null;
  /** Minimum profit in dollars, for plotting only. */
  surplus: number | null;
};

export function MarketHistory({ group, budget, strategy = "no" }: { group: string; budget: bigint; strategy?: Strategy }) {
  const [selected, setSelected] = useState(() => PRESET_BUDGETS_MICRO.some(value => value === budget) ? budget : PRESET_BUDGETS_MICRO[1]!);
  const [side, setSide] = useState<Strategy>(strategy);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const configured = backendUrl();
  const history = useLoad(configured.ok ? `${group}:24h` : null, signal => {
    if (!configured.ok) throw new Error(configured.reason);
    return readScannerHistory({ backend: configured.origin, group, window: "24h", points: 240, signal });
  });
  const data = history.phase === "ready" ? history.data : null;
  const rows: PlotPoint[] = data ? data.series.map(source => {
    const quotes = side === "no" ? [source.quote, ...(source.presetQuotes ?? [])] : source.yesQuotes ?? [];
    const quote = quotes.filter((item): item is RecordedQuote => item !== null && item !== undefined)
      .find(item => item.budgetMicro === selected.toString());
    const amount = quote?.protectedSurplusMicro;
    return {
      source,
      quote,
      prices: source.yesPrices,
      driftPpm: source.yesPrices ? signedDriftPpm(source.yesPrices) : null,
      surplus: amount !== null && amount !== undefined && /^-?\d+$/.test(amount) ? Number(BigInt(amount)) / 1_000_000 : null,
    };
  }) : [];
  const active = activeIndex === null ? rows.at(-1) : rows[Math.max(0, Math.min(rows.length - 1, activeIndex))];
  const points = rows.map(row => row.source);
  const gapPoints = rows.map(row => row.driftPpm === null ? null : row.driftPpm / 10_000);
  const surpluses = rows.map(row => row.surplus);
  // Both scales always include the line the readings are judged against: 100% and $0.
  const scale = (values: Array<number | null>, floor: number) => {
    const known = values.filter((value): value is number => value !== null);
    const below = known.some(value => value < 0);
    return niceTicks(Math.min(below ? -floor : 0, ...known), Math.max(floor, ...known), 4);
  };
  const gapTicks = scale(gapPoints, MIN_GAP_SCALE_POINTS);
  const surplusTicks = scale(surpluses, 0.01);
  const dollars = (value: number) => value === 0 ? "$0" : `${value > 0 ? "+" : "−"}$${Math.abs(value).toFixed(2)}`;
  const gapPts = (value: number) => value === 0 ? "100%" : `${value > 0 ? "+" : "−"}${Number(Math.abs(value).toFixed(2))} pts`;
  const latestGap = [...rows].reverse().find(row => row.driftPpm !== null)?.driftPpm ?? null;
  const record = data?.summary.strategyBudgets.find(item => item.strategy === side && item.budgetMicro === selected.toString());
  const labels = data?.series[0]?.outcomeLabels ?? ["Outcome 1", "Outcome 2", "Outcome 3"];
  if (history.phase === "loading" || history.phase === "idle") {
    return <section className="card panel" aria-busy="true"><div className="panel-head"><h3>Recorded history</h3></div><div className="skel" aria-hidden="true"><i style={{ height: 150 }} /><i /></div><p className="sr-only" role="status">Loading recorded market observations…</p></section>;
  }
  if (history.phase === "error" || !configured.ok || !data) {
    return <section className="card panel"><div className="panel-head"><h3>Recorded history</h3></div><p className="mt-note" role="status">Recorded history is unavailable right now. Live prices and the quote are shown separately.</p></section>;
  }
  if (rows.length === 0) {
    return <section className="card panel"><div className="panel-head"><h3>Recorded history</h3><span className="chip">Last 24 hours</span></div><p className="mt-note">No prices were recorded for this market in the last 24 hours.</p></section>;
  }

  return (
    <>
      <section className="card panel" aria-labelledby="mt-gap-title">
        <div className="panel-head"><h3 id="mt-gap-title">Gap from 100%</h3><span className="chip">Last 24 hours · {data.series.length} readings</span></div>
        <HistoryChart points={points} activeIndex={activeIndex} onActive={setActiveIndex} ticks={gapTicks} format={gapPts} reference={0}
          series={[{ name: "Gap", color: "var(--ink)", values: gapPoints }]}
          label="Recorded sum of the three YES prices, as a gap from 100%. The line stops where no price was recorded." />
        <div className="mt-chart-note"><span>Times in UTC</span><span>{active && activeIndex !== null ? `${formatUtcDateTime(active.source.observedAtUnix)} · ${gapLabel(active.driftPpm)}` : `Latest ${gapLabel(latestGap)}`}</span></div>
        <div className="facts">
          <div><span>Average gap, 24h</span><b className="num">{gapSizeLabel(data.summary.quality.meanAbsoluteDriftPpm)}</b></div>
          <div><span>Widest, 24h</span><b className="num">{gapSizeLabel(data.summary.quality.maxAbsoluteDriftPpm)}</b></div>
          <div><span>Recorded {side.toUpperCase()} quotes at {usdMicro(selected)} that were profitable</span><b className="num">{record && record.quotedSamples > 0 ? shareLabel(record.positiveProtectedSamples / record.quotedSamples) : "—"}</b></div>
        </div>
        <p className="mt-fine">Only recorded values are drawn. Time with no record is cut out of the time axis and marked there; a line never crosses it, and a single reading is drawn as a dot.</p>
      </section>

      <section className="card panel" aria-labelledby="mt-history-title">
        <div className="panel-head mt-head-wrap">
          <h3 id="mt-history-title">Prices and minimum profit</h3>
          <div className="mt-controls">
            <span className="segctl" role="group" aria-label="Recorded basket side">
              {(["yes", "no"] as const).map(value => <button key={value} type="button" aria-pressed={side === value} onClick={() => { setSide(value); setActiveIndex(null); }}>{value.toUpperCase()}</button>)}
            </span>
            <span className="segctl" role="group" aria-label="Recorded basket amount">
              {PRESET_BUDGETS_MICRO.map(value => <button key={value.toString()} type="button" aria-pressed={value === selected} onClick={() => { setSelected(value); setActiveIndex(null); }}>{(usdMicro(value) ?? "").replace(/\.00$/, "")}</button>)}
            </span>
          </div>
        </div>
        {!PRESET_BUDGETS_MICRO.some(value => value === budget) ? <p className="mt-note">Your ticket uses {usdMicro(budget)}. Recorded basket estimates exist only for the amounts above; your amount is unchanged.</p> : null}
        <h4 className="mt-chart-title"><span>Outcome prices</span><span>YES price</span></h4>
        <HistoryChart points={points} activeIndex={activeIndex} onActive={setActiveIndex} ticks={PRICE_TICKS} format={value => `${Math.round(value * 100)}¢`}
          series={[0, 1, 2].map(index => ({ name: labels[index] ?? `Outcome ${index + 1}`, color: seriesColors[index]!, values: rows.map(row => row.prices?.[index] ?? null) }))}
          label="Recorded YES prices for the three outcomes. Lines stop at missing readings and identity changes." />
        <div className="legend">{labels.map((label, index) => <span key={`${label}-${index}`} className={outcomeClass(index)}><i className="dot" />{label} <b>{active?.prices ? `${pricePoints(active.prices[index] ?? null)}¢` : "—"}</b></span>)}</div>

        <h4 className="mt-chart-title"><span>{side.toUpperCase()} basket minimum profit</span><span>{usdMicro(selected)} basket · Devnet</span></h4>
        <HistoryChart points={points} activeIndex={activeIndex} onActive={setActiveIndex} ticks={surplusTicks} format={dollars} reference={0}
          series={[{ name: "Minimum profit", color: "var(--surplus)", values: surpluses, area: true }]}
          label={`Recorded ${side.toUpperCase()} minimum profit for ${usdMicro(selected)} baskets. Gaps are not connected.`} />
        <div className="mt-scrub"><span>Earlier</span><input type="range" min="0" max={rows.length - 1} value={activeIndex ?? rows.length - 1} aria-label="Choose a recorded observation to read" onChange={event => setActiveIndex(Number(event.target.value))} /><span>Latest</span></div>
        {active ? <dl className="mt-readout" role="status">
          <div><dt>Observed</dt><dd><time dateTime={isoFromUnix(active.source.observedAtUnix)}>{formatUtcDateTime(active.source.observedAtUnix)}</time></dd></div>
          {active.prices ? active.source.outcomeLabels.map((label, index) => <div key={`${label}-${index}`} className={outcomeClass(index)}>
            <dt><i className="dot" />{label} YES</dt><dd className="num" title={`${yesPercent(active.prices?.[index] ?? Number.NaN)}%`}>{pricePoints(active.prices?.[index] ?? null)}¢</dd>
          </div>) : <div><dt>Outcome prices</dt><dd>Unavailable</dd></div>}
          <div><dt>Gap from 100%</dt><dd className="num">{gapLabel(active.driftPpm)}</dd></div>
          <div><dt>{side.toUpperCase()} minimum profit</dt><dd className="num">{active.surplus === null ? "Unavailable" : signedUsdMicro(Math.round(active.surplus * 1_000_000).toString())}</dd></div>
        </dl> : null}
        <details className="mt-more">
          <summary>Recent recorded quotes</summary>
          <div className="mt-scroll">
            <table className="mt-table">
              <thead><tr><th scope="col">Observed</th><th scope="col">Outcome prices</th><th scope="col">Spend</th><th scope="col">Minimum payout</th><th scope="col">Minimum profit</th></tr></thead>
              <tbody>{[...rows].reverse().slice(0, 24).map(point => {
                const spend = point.quote?.spendMicro;
                const surplus = point.quote?.protectedSurplusMicro;
                const payout = spend && surplus && /^\d+$/.test(spend) && /^-?\d+$/.test(surplus) ? (BigInt(spend) + BigInt(surplus)).toString() : null;
                return <tr key={`${point.source.observedAtUnix}-${point.source.slot}`}>
                  <th scope="row"><time dateTime={isoFromUnix(point.source.observedAtUnix)}>{formatUtcDateTime(point.source.observedAtUnix)}</time>{point.source.breakBefore ? <span className="chip warn">Gap before</span> : null}</th>
                  <td>{point.prices ? point.prices.map(value => `${pricePoints(value)}¢`).join(" · ") : "Unavailable"}</td>
                  <td>{spend ? usdMicro(spend, true) : "Unavailable"}</td>
                  <td>{payout ? usdMicro(payout, true) : "Unavailable"}</td>
                  <td>{surplus ? signedUsdMicro(surplus, true) : "Unavailable"}</td>
                </tr>;
              })}</tbody>
            </table>
          </div>
          <p className="mt-fine">Minimum payout is shown only when spend and minimum profit were stored together for that observation. A recorded quote is evidence of an estimate at that time, not a current offer.</p>
        </details>
        <p className="mt-fine">Collected onchain observations. {data.summary.gapCount} gap{data.summary.gapCount === 1 ? "" : "s"} in the record{data.sampled ? " · sampled" : ""}{data.truncated ? " · history truncated" : ""}. Each observation keeps its original time and market identity.</p>
      </section>
    </>
  );
}
