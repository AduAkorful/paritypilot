"use client";

import { marketOrigin } from "@/components/markets-shared";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { signedDriftPpm, summarizeBasketEffects, type HistoricalClosePrices, type ParityMarket, type ParityReport, type ParityWindow } from "@paritypilot/domain";
import { Shell } from "@/components/shell";
import { backendUrl } from "@/lib/backend";
import { useLoad, type Load } from "@/lib/load";
import { usdMicro } from "@/lib/money";
import { gapDirection, gapMeaning, gapSizeLabel, shareLabel, sparkSegments, yesSumLabel } from "@/lib/parity";
import { formatUtcShortDateTime, formatUtcTime, isoFromUnix } from "@/lib/time";
import { readLastRecordedPricesBatch, readParityReport } from "@/scanner/client";
import type { InitialParity } from "@/scanner/server";

const REFRESH_MS = 60_000;
const SPARK_WIDTH = 320;
const SPARK_HEIGHT = 64;
// The gauge and the line are clipped at ±10 points so one extreme sample cannot flatten every other market's chart.
const SPARK_SCALE_PPM = 100_000;
const BATCH = 100;

type Recorded = Load<Map<string, HistoricalClosePrices>>;

const closedGroups = (report: ParityReport) => report.markets.filter(market => !market.open).map(market => market.groupAddress).join(",");

export function ParityView({ initial }: { initial: InitialParity | null }) {
  const configured = backendUrl();
  // What the server already read stands in for the first request of each kind; later refreshes go to the backend as before.
  const seededReport = useMemo(() => initial ? { key: "parity", data: initial.report } : undefined, [initial]);
  const seededRecorded = useMemo(() => initial?.recorded
    ? { key: `recorded:${closedGroups(initial.report)}`, data: new Map(initial.recorded.map(item => [item.groupAddress, item])) }
    : undefined, [initial]);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick(value => value + 1), REFRESH_MS);
    return () => clearInterval(timer);
  }, []);
  const report = useLoad(configured.ok ? "parity" : null, signal => {
    if (!configured.ok) throw new Error(configured.reason);
    return readParityReport({ backend: configured.origin, signal });
  }, tick, seededReport, { keepDataOnError: true });

  // A closed market has no live price, so its card shows the last prices recorded before trading stopped.
  const closedKey = report.phase === "ready" ? closedGroups(report.data) : "";
  const recorded: Recorded = useLoad(configured.ok && closedKey ? `recorded:${closedKey}` : null, async signal => {
    if (!configured.ok) throw new Error(configured.reason);
    const groups = closedKey.split(",");
    const results = new Map<string, HistoricalClosePrices>();
    for (let offset = 0; offset < groups.length; offset += BATCH) {
      const batch = await readLastRecordedPricesBatch({ backend: configured.origin, groups: groups.slice(offset, offset + BATCH), signal });
      batch.forEach(item => results.set(item.groupAddress, item));
    }
    return results;
  }, 0, seededRecorded);

  const markets = report.phase === "ready" ? report.data.markets : [];
  const open = markets.filter(market => market.open);
  const closed = markets.filter(market => !market.open);

  return (
    <Shell current="Parity">
      <div className="mk-head">
        <div>
          <h1 className="title">Monitor</h1>
          <p className="sub"><span>One outcome has to win, so a market&rsquo;s YES prices should add up to 100%. This is how far each one sits from it.</span></p>
        </div>
        {report.phase === "ready" ? (
          <span className={report.refreshError ? "ac-updated" : "pulse-dot"}>Updated {formatUtcTime(report.data.asOfUnix)}</span>
        ) : null}
      </div>

      {!configured.ok ? <div className="banner bad ac-banner" role="status"><b>The monitor is not connected.</b><span>{configured.reason}</span></div> : null}
      {report.phase === "loading" ? <MonitorSkeleton /> : null}
      {report.phase === "error" ? (
        <div className="banner bad ac-banner" role="status"><b>Monitor figures are unavailable right now.</b><span>{report.message} Retrying every minute.</span></div>
      ) : null}

      {report.phase === "ready" ? <>
        {report.refreshError ? (
          <div className="banner warn ac-banner" role="status"><b>The last refresh failed.</b><span>Showing the previous figures. Retrying every minute.</span></div>
        ) : null}
        {markets.length === 0 ? (
          <div className="card empty">
            <h3>No recorded prices yet</h3>
            <p>Listed markets appear here once their prices have been recorded. Nothing is estimated in the meantime.</p>
            <Link className="btn btn-primary" href="/scanner">See markets</Link>
          </div>
        ) : <>
          <Summary report={report.data} openCount={open.length} />
          {open.length ? (
            <section className="mn-section" aria-labelledby="monitor-open">
              <div className="mn-h">
                <h2 id="monitor-open">Trading now <span>{open.length}</span></h2>
                <p>Profitable share uses a {usdMicro(report.data.budgetMicro)} basket on either side, after fees and slippage.</p>
              </div>
              <ul className="mn-list">
                {open.map(market => <li key={market.groupAddress}><MarketCard market={market} budgetMicro={report.data.budgetMicro} recorded={recorded} /></li>)}
              </ul>
            </section>
          ) : null}
          {closed.length ? (
            <section className="mn-section" aria-labelledby="monitor-closed">
              <div className="mn-h">
                <h2 id="monitor-closed">Closed <span>{closed.length}</span></h2>
                <p>Trading has ended. Each shows the last prices recorded before it closed, not a closing price.</p>
              </div>
              <ul className="mn-list">
                {closed.map(market => <li key={market.groupAddress}><MarketCard market={market} budgetMicro={report.data.budgetMicro} recorded={recorded} /></li>)}
              </ul>
            </section>
          ) : null}
        </>}
        <HowToRead />
      </> : null}
    </Shell>
  );
}

function Summary({ report, openCount }: { report: ParityReport; openCount: number }) {
  const total = report.markets.length;
  const live = report.markets.filter(market => market.current);
  const widest = live.reduce<ParityMarket | null>((best, market) =>
    !best || Math.abs(market.current!.driftPpm) > Math.abs(best.current!.driftPpm) ? market : best, null);
  const quoted = report.markets.filter(market => market.windows["24h"].positiveBasketShare !== null);
  const profitable = quoted.filter(market => (market.windows["24h"].positiveBasketShare ?? 0) > 0).length;
  const averages = report.markets.map(market => market.windows["24h"].meanAbsoluteDriftPpm).filter((value): value is number => value !== null);
  // With no live price, no quote and no recorded price, three tiles of dashes would say less than one plain sentence.
  if (!widest && quoted.length === 0 && averages.length === 0) {
    return (
      <div className="card mn-idle" role="status">
        <span className="mn-idle-mark" aria-hidden="true" />
        <div>
          <b>{openCount ? "No prices have been recorded in the last 24 hours" : "No market is trading right now"}</b>
          <p>{openCount
            ? "Figures appear here as soon as a price is recorded. Nothing is estimated in the meantime."
            : `${total === 1 ? "The one listed market has" : `All ${total} listed markets have`} closed. Their last recorded prices are below. Live figures return when a new market opens.`}</p>
        </div>
        <Link className="btn btn-ghost btn-sm" href="/scanner">See markets</Link>
      </div>
    );
  }
  const mean = averages.length ? averages.reduce((sum, value) => sum + value, 0) / averages.length : null;
  const effect = summarizeBasketEffects(report.markets);
  return (<>
    {effect ? (
      <div className="card mn-effect">
        <div>
          <span>Gap around buys made through ParityPilot</span>
          <b className="fig">{gapSizeLabel(effect.beforePpm)} <i aria-hidden="true">→</i><span className="sr-only"> before, </span> {gapSizeLabel(effect.afterPpm)}<span className="sr-only"> after</span></b>
        </div>
        <p>Average distance from 100% just before the first buy and just after the latest, across {effect.markets === 1 ? "1 market" : `${effect.markets} markets`} and {effect.buys === 1 ? "1 confirmed buy" : `${effect.buys} confirmed buys`}. These are recorded prices. Other traders move them too, so this shows what happened, not what the buys caused.</p>
      </div>
    ) : null}
    <div className="tiles mn-tiles">
      <div className="card tile">
        <span>Trading now</span>
        <b className="fig">{openCount} of {total}</b>
        <small>listed {total === 1 ? "market" : "markets"}</small>
      </div>
      <div className={`card tile${widest && gapDirection(widest.current!.driftPpm) !== "even" ? " hot" : ""}`}>
        <span>Widest gap right now</span>
        <b className="fig">{widest ? gapSizeLabel(widest.current!.driftPpm) : "—"}</b>
        <small>{widest ? widest.name : "No market has a live price"}</small>
      </div>
      <div className="card tile">
        <span>Had a profitable basket, 24h</span>
        <b className="fig">{quoted.length ? `${profitable} of ${quoted.length}` : "—"}</b>
        <small>{quoted.length ? `On ${usdMicro(report.budgetMicro)}, after fees and slippage` : "No quotes were recorded"}</small>
      </div>
      <div className="card tile">
        <span>Average gap, 24h</span>
        <b className="fig">{gapSizeLabel(mean)}</b>
        <small>{averages.length ? `Across ${averages.length} ${averages.length === 1 ? "market" : "markets"} with recorded prices` : "No prices were recorded"}</small>
      </div>
    </div>
  </>);
}

function MonitorSkeleton() {
  return (
    <div className="mn-list mn-skeleton" role="status" aria-label="Reading market history">
      {[0, 1, 2].map(index => (
        <div key={index} className="card skel mn-skel">
          <div><i style={{ width: "55%" }} /><i style={{ width: "35%", height: 10 }} /></div>
          <div><i style={{ width: "100%", height: 12 }} /></div>
        </div>
      ))}
    </div>
  );
}

function gapWords(driftPpm: number | null | undefined): string {
  const direction = gapDirection(driftPpm);
  if (direction === "over") return `${gapSizeLabel(driftPpm)} over 100%`;
  if (direction === "under") return `${gapSizeLabel(driftPpm)} under 100%`;
  if (direction === "even") return "At 100%";
  return "No live price";
}

/** Which basket the gap points at, before fees. The profitable share below says whether it survives them. */
function favours(driftPpm: number | null | undefined): string | null {
  const direction = gapDirection(driftPpm);
  if (direction === "over") return "Points to a NO basket, before fees";
  if (direction === "under") return "Points to a YES basket, before fees";
  if (direction === "even") return "No basket has an edge";
  return null;
}

/**
 * Where the sum of a market's YES prices sits against 100%: left of the mark is under, right is over.
 * The scale stops at ±10 points; a wider gap is pinned to the end and drawn as an arrow.
 */
function Gauge({ driftPpm, muted = false }: { driftPpm: number | null; muted?: boolean }) {
  const clamped = driftPpm === null ? null : Math.max(-SPARK_SCALE_PPM, Math.min(SPARK_SCALE_PPM, driftPpm));
  const position = clamped === null ? null : 50 + (clamped / SPARK_SCALE_PPM) * 50;
  const beyond = driftPpm !== null && Math.abs(driftPpm) > SPARK_SCALE_PPM;
  const direction = gapDirection(driftPpm);
  return (
    <div className={`mn-gauge${muted ? " muted" : ""}`} data-side={direction ?? "none"} aria-hidden="true">
      <div className="mn-track">
        {position !== null && direction !== "even" ? <i className="mn-fill" style={{ left: `${Math.min(50, position)}%`, width: `${Math.abs(position - 50)}%` }} /> : null}
        <i className="mn-mid" />
        {position !== null ? <i className={`mn-dot${beyond ? " beyond" : ""}`} style={{ left: `${position}%` }} /> : null}
      </div>
      <div className="mn-scale"><span>Under · YES side</span><span>100%</span><span>Over · NO side</span></div>
    </div>
  );
}

function MarketCard({ market, budgetMicro, recorded }: { market: ParityMarket; budgetMicro: string; recorded: Recorded }) {
  const day = market.windows["24h"];
  const week = market.windows["7d"];
  const last = recorded.phase === "ready" ? recorded.data.get(market.groupAddress)?.price ?? null : null;
  // An open market shows its live sum. A closed one shows the last sum recorded before trading stopped, labelled as such.
  const lastDrift = last ? signedDriftPpm(last.yesPrices) : null;
  const drift = market.current ? market.current.driftPpm : market.open ? null : lastDrift;
  const direction = gapDirection(drift);
  const href = `/market/${market.groupAddress}?budget=${budgetMicro}&strategy=${direction === "under" ? "yes" : "no"}`;
  const hasHistory = day.pricedSamples > 0 || week.pricedSamples > 0;
  const figureLabel = market.current ? "Sum of YES prices now"
    : market.open ? "Sum of YES prices"
    : last ? "Last recorded sum" : "Last recorded sum";
  const figureNote = market.current ? favours(drift)
    : market.open ? "Waiting for a live price"
    : last ? <>Recorded <time dateTime={isoFromUnix(last.observedAtUnix)}>{formatUtcShortDateTime(last.observedAtUnix)}</time></>
    : recorded.phase === "loading" ? "Loading the last recorded prices…"
    : recorded.phase === "error" ? "The last recorded prices could not be loaded"
    : "No prices were recorded for this market";
  const dayShare = day.positiveBasketShare;
  return (
    <Link className={`card mn-card${market.open ? "" : " closed"}`} href={href}>
      <div className="mn-about">
        <h3>{market.name}</h3>
        <p className="mn-meta">
          <span>{marketOrigin(market)}</span>
          <span>{market.open ? "Closes" : "Closed"} <time dateTime={isoFromUnix(market.endUnix)}>{formatUtcShortDateTime(market.endUnix)}</time></span>
        </p>
        <p className="mn-outcomes">{market.outcomeLabels.join(" · ")}</p>
      </div>
      <div className="mn-now" title={market.current ? gapMeaning(drift) : undefined}>
        <span className="mn-label">{figureLabel}</span>
        <div className="mn-figure">
          <b className="fig">{drift !== null ? yesSumLabel(drift) : "—"}</b>
          {drift !== null ? <span className={`chip${direction === "even" ? "" : market.open ? " good" : ""}`}>{gapWords(drift)}</span> : null}
        </div>
        <small>{figureNote}</small>
      </div>
      <div className="mn-where">
        <Gauge driftPpm={drift} muted={!market.open} />
      </div>
      <span className="go" aria-hidden="true">→</span>
      {market.open || hasHistory ? (
        <div className="mn-detail">
          <div className="mn-chart">
            <span className="mn-label">Gap over the last 24 hours</span>
            <Spark market={market} />
            {day.pricedSamples > 0 ? <div className="mn-axis" aria-hidden="true"><span>24h ago</span><span>Dashed line is 100%</span><span>Now</span></div> : null}
          </div>
          <dl className="mn-stats">
            <Stat label="Average gap, 24h" value={gapSizeLabel(day.meanAbsoluteDriftPpm)} note={coverage(day)} />
            <Stat label="Widest gap, 24h" value={gapSizeLabel(day.maxAbsoluteDriftPpm)} />
            <Stat label="Average gap, 7 days" value={gapSizeLabel(week.meanAbsoluteDriftPpm)} note={coverage(week)} />
            <Stat label="Within 1 pt, 24h" value={shareLabel(day.withinOnePercentShare)} />
            <div className="mn-profit">
              <dt>Profitable basket, 24h</dt>
              <dd className="num">{shareLabel(dayShare)}</dd>
              <div className="meter" aria-hidden="true"><i style={{ width: `${Math.max(0, Math.min(1, dayShare ?? 0)) * 100}%` }} /></div>
              <small>{dayShare === null ? "No quotes were recorded" : `of recorded quotes · 7 days ${shareLabel(week.positiveBasketShare)}`}</small>
            </div>
          </dl>
        </div>
      ) : null}
    </Link>
  );
}

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd className="num">{value}</dd>
      {note ? <small>{note}</small> : null}
    </div>
  );
}

function HowToRead() {
  return (
    <section className="card mn-how" aria-labelledby="monitor-how">
      <div>
        <h2 id="monitor-how">How to read this</h2>
        <p>Each outcome trades on its own pm-AMM curve, so nothing forces a market&rsquo;s YES prices to add up to 100%. The gap is where a basket can lock in a result.</p>
        <div className="mn-key">
          <Gauge driftPpm={42_000} />
          <p>Example: a market&rsquo;s prices add up to 104.2%, so the dot sits 4.2 points right of the 100% mark.</p>
        </div>
      </div>
      <ul>
        <li><b>Over 100%</b> points to a NO basket and <b>under 100%</b> to a YES basket, before fees. The scale runs 10 points each way; a wider gap is pinned to the end.</li>
        <li><b>Average and widest gap</b> come from prices recorded once a minute, read every five minutes (24 hours) or every 30 minutes (7 days). Stretches with no recorded price are left out and show as breaks in the line. They are never filled in.</li>
        <li><b>Within 1 pt</b> is the share of recorded prices where the sum sat within one point of 100%.</li>
        <li><b>Had a profitable basket</b> is the share of recorded quotes where a basket&rsquo;s minimum payout beat its exact cost. A gap on its own is not enough: fees and price impact can use it up.</li>
      </ul>
    </section>
  );
}

function coverage(window: ParityWindow): string | undefined {
  if (window.pricedSamples === 0) return "No prices recorded";
  return window.truncated ? "Partial window" : undefined;
}

function Spark({ market }: { market: ParityMarket }) {
  const segments = sparkSegments(market.spark, SPARK_WIDTH, SPARK_HEIGHT, SPARK_SCALE_PPM);
  if (segments.length === 0) return <p className="mn-none">No prices were recorded in the last 24 hours.</p>;
  return (
    <svg className="gspark" viewBox={`0 0 ${SPARK_WIDTH} ${SPARK_HEIGHT}`} preserveAspectRatio="none" role="img"
      aria-label={`Gap over the last 24 hours for ${market.name}, clipped at plus or minus 10 points. The dashed line is 100%.`}>
      <line x1="0" x2={SPARK_WIDTH} y1={SPARK_HEIGHT / 2} y2={SPARK_HEIGHT / 2} stroke="var(--faint)" strokeDasharray="3 4" vectorEffect="non-scaling-stroke" />
      {segments.map((points, index) => (
        <polyline key={index} points={points} fill="none" stroke="var(--rule)" strokeWidth="1.8" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      ))}
    </svg>
  );
}
