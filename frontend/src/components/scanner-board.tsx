"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { PRESET_BUDGETS_MICRO, type HistoricalClosePrices, type OutcomeChoiceView, type ScannerCatalog, type ScannerRow } from "@paritypilot/domain";
import { useClockMs, useQuoteClock } from "@/lib/quote-clock";
import { driftOf, gapWords, marketOrigin, outcomesOf } from "@/components/markets-shared";
import { ParityBar, ParityLegend } from "@/components/parity-bar";
import { Shell } from "@/components/shell";
import { creatorHasSettled, creatorLine, waitLabel } from "@/lib/creator";
import { backendUrl } from "@/lib/backend";
import { budgetInputText, budgetMessage, readBudget, reasonLine, routeBudget, showPrices } from "@/lib/rows";
import { signedUsdMicro, usdMicro } from "@/lib/money";
import { orderByProtectedRanking, orderByProfitPerDay, rowProfitRate } from "@/lib/board-order";
import { daysLabel, perDayLabel, yearLabel } from "@/lib/profit-rate";
import { yesSumLabel } from "@/lib/parity";
import { formatUtcDateTime, formatUtcShortDateTime, formatUtcTime, isoFromUnix } from "@/lib/time";
import { glossary } from "@/lib/glossary";
import { TermHint } from "@/components/term-hint";
import { OutcomeBoard } from "@/components/outcome-board";
import { readLastRecordedPricesBatch, readOutcomeBoard, readScannerCatalog } from "@/scanner/client";
import { listenForMarketChanges } from "@/lib/live-events";
import { usePollingLoad, type SeededLoad } from "@/lib/load";
import { BACKING_AT_RISK_MICRO, backingSummary, centsLabel } from "@/lib/outcome";

const BUDGET_DEBOUNCE_MS = 400;

export function ScannerBoard({ initial }: { initial: SeededLoad<ScannerCatalog | null> }) {
  const params = useSearchParams();
  const budget = routeBudget(params.get("budget"));
  const sides = params.get("strategy");
  const strategy = sides === "yes" || sides === "no" ? sides : "both";
  const [refresh, setRefresh] = useState(0);
  const [view, setView] = useState<"baskets" | "outcomes">("baskets");
  const [sort, setSort] = useState<"profit" | "perDay">("profit");
  const [search, setSearch] = useState("");
  const [marketFilter, setMarketFilter] = useState<"all" | "open" | "archive">("all");
  const [settledCreators, setSettledCreators] = useState(false);
  // null shows the applied budget; a string is what the person is typing, including an empty field.
  const [draft, setDraft] = useState<string | null>(null);
  const [customError, setCustomError] = useState<string | null>(null);
  const debounce = useRef<number | null>(null);
  useEffect(() => () => { if (debounce.current !== null) window.clearTimeout(debounce.current); }, []);
  const applyBudget = (value: bigint, keepDraft = false) => {
    if (debounce.current !== null) { window.clearTimeout(debounce.current); debounce.current = null; }
    setCustomError(null);
    if (!keepDraft) setDraft(null);
    if (value !== budget) window.history.replaceState(null, "", `?budget=${value}&strategy=${strategy}`);
  };
  const editBudget = (value: string) => {
    setDraft(value);
    if (debounce.current !== null) { window.clearTimeout(debounce.current); debounce.current = null; }
    const parsed = readBudget(value);
    if (!parsed.ok) { setCustomError(parsed.reason === "empty" ? null : budgetMessage(parsed.reason)); return; }
    setCustomError(null);
    debounce.current = window.setTimeout(() => applyBudget(parsed.micro, true), BUDGET_DEBOUNCE_MS);
  };
  const commitBudget = () => {
    if (draft === null) return;
    const parsed = readBudget(draft);
    if (parsed.ok) applyBudget(parsed.micro);
    else if (parsed.reason === "empty") { setDraft(null); setCustomError(null); }
    else setCustomError(budgetMessage(parsed.reason));
  };
  const catalog = useBoard(budget, refresh, strategy, initial);
  const connection = catalog.phase === "ready" ? catalog.data.connection : catalog.phase === "error" ? "unavailable" : undefined;
  const clock = useClockMs();
  const now = clock || (catalog.phase === "ready" ? catalog.data.asOfUnix * 1000 : 0);
  const rawRanking = catalog.phase === "ready" ? catalog.data.protectedRanking : [];
  // Ordering is derived during render from the protected ranking, so first paint and every refresh agree.
  const listed = catalog.phase === "ready" ? orderByProtectedRanking(catalog.data.groups, rawRanking) : [];
  const ranked = rawRanking.filter(row => row.quoteValidUntilUnix !== null && row.quoteValidUntilUnix * 1000 > now);
  const qualifying = new Map(ranked.map(row => [row.groupAddress, row]));
  const active = listed.filter(row => row.lifecycle === "active" || row.lifecycle === "pending_start");
  const past = listed.filter(row => row.lifecycle !== "active" && row.lifecycle !== "pending_start");
  const matchesSearch = (row: ScannerRow) => (!settledCreators || creatorHasSettled(row.creator)) && (!search.trim() || [row.name, row.groupAddress, ...row.outcomeLabels].some(value => value.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())));
  const shownActive = active.filter(row => matchesSearch(row) && marketFilter !== "archive").map(row => qualifying.get(row.groupAddress) ?? row);
  const nowUnix = Math.floor(now / 1000);
  // Ranking by profit per day only reorders the open markets; which baskets qualify is unchanged.
  const visibleActive = sort === "perDay" ? orderByProfitPerDay(shownActive, nowUnix) : shownActive;
  const visiblePast = past.filter(row => matchesSearch(row) && marketFilter !== "open");
  const pastKey = past.map(row => row.groupAddress).join(",");
  const [pastPricesState, setPastPrices] = useState<{ key: string; data: Map<string, HistoricalClosePrices>; failed?: boolean }>(() => ({ key: "", data: new Map() }));
  const pastPrices = pastPricesState.key === pastKey ? pastPricesState.data : new Map<string, HistoricalClosePrices>();
  const pastPricesFailed = pastPricesState.key === pastKey && pastPricesState.failed === true;
  useEffect(() => {
    if (!pastKey || catalog.phase !== "ready") return;
    const configured = backendUrl();
    if (!configured.ok) return;
    const groups = pastKey.split(",");
    const controller = new AbortController();
    let current = true;
    void (async () => {
      const results = new Map<string, HistoricalClosePrices>();
      try {
        for (let offset = 0; offset < groups.length; offset += 100) {
          const batch = await readLastRecordedPricesBatch({ backend: configured.origin, groups: groups.slice(offset, offset + 100), signal: controller.signal });
          batch.forEach(item => results.set(item.groupAddress, item));
          if (!current) return;
          setPastPrices({ key: pastKey, data: new Map(results) });
        }
      } catch {
        // Past prices are supplementary; the current market board remains usable. Rows say the read failed.
        if (current) setPastPrices({ key: pastKey, data: new Map(results), failed: true });
      }
    })();
    return () => { current = false; controller.abort(); };
  }, [pastKey, catalog.phase]);
  const shownCount = { all: active.filter(matchesSearch).length + past.filter(matchesSearch).length, open: active.filter(matchesSearch).length, archive: past.filter(matchesSearch).length };
  const lastUpdate = catalog.phase === "ready" ? catalog.data.lastSuccessfulRefreshUnix : null;
  // What backing one outcome costs, for the markets where no basket pays. Supplementary: rows stand without it.
  const configuredBackend = backendUrl();
  const outcomePrices = usePollingLoad(view === "baskets" && configuredBackend.ok ? "board-outcome-prices" : null, signal => {
    if (!configuredBackend.ok) return Promise.reject(new Error(configuredBackend.reason));
    return readOutcomeBoard({ backend: configuredBackend.origin, amountMicro: BACKING_AT_RISK_MICRO, signal });
  }, refresh, 15_000);
  const backing = new Map((outcomePrices.data?.markets ?? []).map(market => [market.groupAddress, market.outcomes]));
  const paying = active.filter(row => qualifying.has(row.groupAddress)).length;
  const amount = usdMicro(budget) ?? "this amount";
  const filtered = search.trim() !== "" || marketFilter !== "all" || settledCreators;
  return (
    <Shell current="Scanner" connection={connection}>
      <section aria-labelledby="markets-title">
        <div className="mk-head">
          <div className="mk-lede">
            <h1 id="markets-title" className="title">Markets</h1>
            <p className="sub">
              <span>{catalog.phase !== "ready" ? "Ranked by minimum profit" : active.length === 0 ? "No markets are open right now" : `${active.length} open · ${paying === 0 ? "no basket pays" : paying === 1 ? "1 basket pays" : `${paying} baskets pay`} on ${amount} right now`}</span>
              {connection === "current"
                ? <span className="pulse-dot">{lastUpdate !== null ? <>Prices updated <time dateTime={isoFromUnix(lastUpdate)}>{formatUtcTime(lastUpdate)}</time></> : "Prices current"}</span>
                : connection === "stale" ? <span className="chip warn">Prices delayed</span>
                : connection === "unavailable" ? <span className="chip warn">Prices unavailable</span>
                : null}
            </p>
          </div>
          <div className="controls">
            <div className="ha-ctl">
              <span id="scanner-amount-label">Amount</span>
              <span className="segctl" role="group" aria-labelledby="scanner-amount-label">
                {PRESET_BUDGETS_MICRO.map(preset => <button key={preset} type="button" aria-pressed={preset === budget && draft === null} onClick={() => applyBudget(preset)}>${budgetInputText(preset)}</button>)}
              </span>
              <form className="ha-amount" onSubmit={event => { event.preventDefault(); commitBudget(); }}>
                <label htmlFor="scanner-budget" className="sr-only">Custom amount in dollars, spent across every buy of a basket in Devnet test USDC</label>
                <span aria-hidden="true">$</span>
                <input id="scanner-budget" inputMode="decimal" autoComplete="off" value={draft ?? budgetInputText(budget)}
                  onChange={event => editBudget(event.target.value)} onBlur={commitBudget}
                  aria-invalid={customError ? true : undefined} aria-describedby={customError ? "scanner-budget-error" : undefined} />
                <button className="sr-only" type="submit">Apply amount</button>
              </form>
            </div>
            <div className="ha-ctl">
              <span id="scanner-side-label">Side</span>
              <nav aria-labelledby="scanner-side-label" className="segctl ha-seg">
                {(["both", "yes", "no"] as const).map(side => <Link key={side} aria-current={side === strategy ? "page" : undefined} href={`/scanner?budget=${budget}&strategy=${side}`}>{side === "both" ? "Best" : side.toUpperCase()}</Link>)}
              </nav>
            </div>
            {customError ? <p id="scanner-budget-error" className="ha-error" role="status">{customError}</p> : null}
          </div>
        </div>
        <div className="ha-views" role="group" aria-label="What the list shows">
          <button type="button" aria-pressed={view === "baskets"} onClick={() => setView("baskets")}>Baskets</button>
          <button type="button" aria-pressed={view === "outcomes"} onClick={() => setView("outcomes")}>Best price per outcome</button>
        </div>
        <div className="ha-toolbar">
          <div className="tabs" role="group" aria-label="Market status filter" hidden={view === "outcomes"}>
            {(["all", "open", "archive"] as const).map(value => <button key={value} type="button" aria-pressed={marketFilter === value} onClick={() => setMarketFilter(value)}>{value === "all" ? "All" : value === "open" ? "Open" : "Closed"}<span>{shownCount[value]}</span></button>)}
          </div>
          <div className="ha-tools">
            {view === "baskets" ? <label className="ha-sort"><span>Sort by</span>
              <select value={sort} onChange={event => setSort(event.target.value === "perDay" ? "perDay" : "profit")}>
                <option value="profit">Minimum profit</option>
                <option value="perDay">Profit per day</option>
              </select></label> : null}
            <label className="ha-check" title="Show only markets whose creator has named a winner in an earlier market."><input type="checkbox" checked={settledCreators} onChange={event => setSettledCreators(event.target.checked)} /> Creator has settled before</label>
            <label className="ha-search"><span className="sr-only">Search markets</span><input type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Search markets" /></label>
            <button type="button" className="ha-refresh" onClick={() => setRefresh(value => value + 1)}><span className="ha-refresh-word">Refresh</span> <span aria-hidden="true">↻</span></button>
          </div>
        </div>
      </section>

      {catalog.phase === "missing" ? (
        <div className="banner warn ha-status" role="status"><b>Markets cannot be read</b><span>{catalog.reason}</span></div>
      ) : connection === "stale" || connection === "unavailable" ? (
        <div className="banner warn ha-status" role="status">
          <b>{connection === "stale" ? "Prices are delayed" : "Prices are unavailable"}</b>
          <span>
            These are the last prices received. Buying prices the basket again first.
            {lastUpdate !== null ? <> Last update <time dateTime={isoFromUnix(lastUpdate)}>{formatUtcTime(lastUpdate)}</time>.</> : null}
            {catalog.phase === "error" ? ` ${catalog.message}` : ""}
          </span>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => setRefresh(value => value + 1)}>Try again</button>
        </div>
      ) : null}

      {view === "outcomes" ? <section aria-label="Best price per outcome"><OutcomeBoard search={search} /></section> : catalog.phase === "loading" ? (
        <div className="mcols" role="status" aria-label="Reading markets">
          <div className="mlist ha-loading">
            {[0, 1, 2].map(index => <div key={index} className="card ha-skel-row skel" aria-hidden="true"><i style={{ maxWidth: 260 }} /><i style={{ height: 10 }} /><i style={{ maxWidth: 120 }} /></div>)}
          </div>
          <p className="sr-only">Reading markets…</p>
        </div>
      ) : (
        <section className="mcols" aria-label="Markets">
          {visibleActive.length + visiblePast.length > 0 ? <>
            <div className="mhead" aria-hidden="true"><span>Market</span><span>Prices against 100%</span><span>A basket on {amount}, or one outcome</span><span /></div>
            <ul className="mlist ha-list">
              {visibleActive.map(row => <QuoteRow key={row.groupAddress} row={row} budget={budget} boardStrategy={strategy} current={connection === "current"} qualifying={qualifying.has(row.groupAddress)} nowUnix={nowUnix} backing={backing.get(row.groupAddress)} />)}
              {visiblePast.map(row => <QuoteRow key={row.groupAddress} row={row} budget={budget} boardStrategy={strategy} current={connection === "current"} historical={pastPrices.get(row.groupAddress)} historicalFailed={pastPricesFailed} />)}
            </ul>
          </> : (
            <div className="card empty" role="status">
              <h3>{listed.length > 0 ? "No markets match these filters" : connection === "current" ? "No markets are listed yet" : connection === "stale" ? "Market data is delayed" : "Market data is unavailable"}</h3>
              <p>{listed.length > 0 ? "Change the search or the status filter to see other markets." : connection === "current" ? "Markets appear here once they pass the listing checks. Check back when one is available; the rest of the app stays usable." : "Markets appear here as soon as market data is back. Try again in a moment."}</p>
              {listed.length > 0 && filtered
                ? <button type="button" className="btn btn-ghost" onClick={() => { setSearch(""); setMarketFilter("all"); setSettledCreators(false); }}>Clear filters</button>
                : <button type="button" className="btn btn-ghost" onClick={() => setRefresh(value => value + 1)}>Refresh markets</button>}
            </div>
          )}
          <p className="note ha-terms">
            <TermHint term="Minimum profit">{glossary.protectedSurplus}</TermHint>
            <TermHint term="Up to">{glossary.optimisticSurplus}</TermHint>
            <TermHint term="Basket">{glossary.basket}</TermHint>
            <Link href="/#how-it-works" className="ha-link">How it works</Link>
          </p>
        </section>
      )}
    </Shell>
  );
}

function QuoteRow({ row, budget, boardStrategy, current, qualifying = false, historical, historicalFailed = false, nowUnix = 0, backing }: { row: ScannerRow; backing?: readonly OutcomeChoiceView[]; budget: bigint; boardStrategy: "yes" | "no" | "both"; current: boolean; qualifying?: boolean; nowUnix?: number; historical?: HistoricalClosePrices; historicalFailed?: boolean }) {
  const expired = useQuoteClock(row.quoteValidUntilUnix);
  const active = row.lifecycle === "active" || row.lifecycle === "pending_start";
  // The last quote stays on screen until a newer one replaces it; an older one is labelled with its time.
  const delayed = !current || expired || row.quoteState === "stale";
  const figures = row.lifecycle === "active" && (row.quoteState === "fresh" || row.quoteState === "stale") && row.protectedSurplusMicro !== null && row.quotedAtUnix !== null;
  const quoteStatus = reasonLine(row);
  const quoteTime = delayed && row.quotedAtUnix !== null ? `Last price ${formatUtcTime(row.quotedAtUnix, true)}. Buying prices the basket again first.`
    : `Quote good until ${row.quoteValidUntilUnix ? formatUtcTime(row.quoteValidUntilUnix, true) : "unavailable"}.`;
  // The row's own best side when the board shows both; otherwise the board's side.
  const side = row.strategy ?? (boardStrategy === "yes" ? "yes" : "no");
  const protectedValue = figures ? signedUsdMicro(row.protectedSurplusMicro) : null;
  const optimisticValue = figures ? signedUsdMicro(row.optimisticSurplusMicro) : null;
  const sideChip = <span className="chip side">{side.toUpperCase()} basket</span>;

  // Open markets show their latest prices. Closed markets show the last recorded prices, labelled as such.
  const recorded = active ? null : historical?.price ?? null;
  const prices = active ? (showPrices(row) ? row.yesPrices : null) : recorded?.yesPrices ?? null;
  const outcomes = outcomesOf(recorded?.outcomeLabels ?? row.outcomeLabels, prices);
  const drift = driftOf(prices);

  const rate = figures && qualifying && nowUnix > 0 ? rowProfitRate(row, nowUnix) : null;
  const single = !qualifying && backing ? backingSummary(backing) : null;
  const creator = active ? creatorLine(row.creator) : null;
  const closesIn = row.lifecycle === "active" && nowUnix > 0 && row.endUnix > nowUnix ? waitLabel(row.endUnix - nowUnix) : null;
  let edge: React.ReactNode;
  if (figures && qualifying) {
    edge = <div className="edge">
      <b className="fig profit">{protectedValue ?? "—"}</b>
      <div className="under">{sideChip}{optimisticValue ? <span className="num">up to {optimisticValue}</span> : null}</div>
      {rate ? <p className="ha-rate"><span className="ha-rate-fig num">{perDayLabel(rate)}</span> over {daysLabel(rate)} until trading closes · {yearLabel(rate)}</p> : null}
      <p className="ha-sub">Pay {usdMicro(row.spendMicro) ?? "—"}, get back at least {usdMicro(row.protectedPayoutMicro) ?? "—"}. {quoteTime}</p>
    </div>;
  } else if (single && row.lifecycle === "active") {
    // No basket pays here, but every outcome can still be backed; say what that costs.
    edge = <div className="edge none ha-back">
      <b>Back one outcome</b>
      <div className="under"><span>Each $1.00 of payout costs <span className="num">{single.lowPpm === single.highPpm ? centsLabel(single.lowPpm) : `${centsLabel(single.lowPpm)} to ${centsLabel(single.highPpm)}`}</span> after fees, at {usdMicro(BACKING_AT_RISK_MICRO)}</span></div>
      <p className="ha-sub">{single.viaOthers > 0 ? `Buying NO on the others is the cheaper way for ${single.viaOthers} of ${row.outcomeLabels.length} outcomes. ` : ""}No basket beats the fees at this amount{figures && protectedValue ? <> (<span className="num">{protectedValue}</span> minimum)</> : null}.</p>
    </div>;
  } else if (figures) {
    edge = <div className="edge none">
      <b>No basket beats the fees</b>
      <div className="under">{sideChip}<span className="num">{protectedValue ?? "—"} minimum{optimisticValue ? `, up to ${optimisticValue}` : ""}</span></div>
      <p className="ha-sub">{reasonLine(row)}</p>
    </div>;
  } else if (row.lifecycle === "pending_start") {
    edge = <div className="edge none"><b>Opens later</b><div className="under">Trading has not opened yet. {reasonLine(row)}</div></div>;
  } else if (active) {
    edge = <div className="edge none"><b>{row.quotedAtUnix === null ? "Getting the first quote" : "No basket to buy right now"}</b><div className="under">{sideChip}<span>{quoteStatus}</span></div></div>;
  } else if (row.lifecycle === "resolved" && row.winningLeg !== null) {
    edge = <div className="edge none"><b>Settled</b><div className="under"><span className="chip good">{row.outcomeLabels[row.winningLeg]} won</span></div></div>;
  } else if (row.lifecycle === "cancelled") {
    edge = <div className="edge none"><b>Cancelled</b><div className="under">No normal winning outcome</div></div>;
  } else if (row.lifecycle === "unavailable") {
    edge = <div className="edge none"><b>Unavailable</b><div className="under">{reasonLine(row)}</div></div>;
  } else {
    edge = <div className="edge none"><b>{row.lifecycle === "resolved" ? "Settled" : "Awaiting the result"}</b><div className="under">Trading closed</div></div>;
  }

  return (
    <li>
      <Link className={`mrow card${active ? "" : " ha-closed"}`} href={`/market/${row.groupAddress}?budget=${budget}&strategy=${side}`}>
        <div>
          <h3>{row.name}</h3>
          <div className="meta">
            <span>{marketOrigin(row)}</span><span aria-hidden="true">·</span>
            <span>{active ? "Closes" : row.lifecycle === "unavailable" ? "End time" : "Closed"} <time dateTime={isoFromUnix(row.endUnix)}>{formatUtcShortDateTime(row.endUnix)}</time>{closesIn ? `, in ${closesIn}` : ""}</span>
            {creator ? <span className="ha-creator">{creator}</span> : null}
          </div>
        </div>
        <div>
          <div className="barline">
            <ParityBar outcomes={outcomes} flat={!(figures && qualifying)} />
            <div className="sum">
              <b className="fig">{drift !== null ? yesSumLabel(drift) : "—"}</b>
              <span>{drift !== null ? active ? gapWords(drift) : "last recorded" : active ? "no live price" : historical === undefined && !historicalFailed ? "loading" : "no record"}</span>
            </div>
          </div>
          <ParityLegend outcomes={outcomes} />
          {active ? null : recorded
            ? <p className="ha-rec">Last recorded before trading closed, <time dateTime={isoFromUnix(recorded.observedAtUnix)}>{formatUtcDateTime(recorded.observedAtUnix)}</time>. Not a closing price.</p>
            : <p className="ha-rec">{historical !== undefined ? "No recorded prices are available for this market." : historicalFailed ? "Recorded prices could not be loaded." : "Loading recorded prices…"}</p>}
        </div>
        {edge}
        <span className="go" aria-hidden="true">→</span>
      </Link>
    </li>
  );
}

function useBoard(budget: bigint, refresh: number, strategy: "yes" | "no" | "both", initial: SeededLoad<ScannerCatalog | null>) {
  const requestKey = `${budget}:${strategy}`;
  const seedMatches = initial.key === requestKey && initial.data !== null && initial.data.requestedBudgetMicro === budget.toString() && initial.data.requestedStrategy === strategy;
  const [state, setState] = useState<
    | { phase: "loading" }
    | { phase: "missing"; reason: string }
    | { phase: "error"; message: string }
    | { phase: "ready"; data: ScannerCatalog }
  >(seedMatches ? { phase: "ready", data: initial.data! } : { phase: "loading" });
  const seededKey = useRef<string | null>(null);
  useEffect(() => {
    const configured = backendUrl();
    if (!configured.ok) return;
    const ctrl = new AbortController();
    let generation = 0;
    let inFlight = false;
    let refreshAfterFlight = false;
    const run = () => {
      if (inFlight) { refreshAfterFlight = true; return; }
      inFlight = true;
      const id = ++generation;
      readScannerCatalog({ backend: configured.origin, budgetMicro: budget, strategy, signal: ctrl.signal })
        .then((data) => {
          if (id !== generation) return;
          setState(previous => {
            const prior = previous.phase === "ready" && previous.data.requestedBudgetMicro === data.requestedBudgetMicro &&
              previous.data.requestedStrategy === data.requestedStrategy ? previous.data : undefined;
            // Keep the last listed markets visible when the backend briefly returns none; display order is computed at render.
            const groups = data.connection !== "current" && !data.groups.length ? prior?.groups ?? [] : data.groups;
            return { phase: "ready", data: { ...data, groups } };
          });
        })
        .catch((error: unknown) => {
          if (id !== generation || ctrl.signal.aborted) return;
          setState(previous => previous.phase === "ready" && previous.data.requestedBudgetMicro === budget.toString() && previous.data.requestedStrategy === strategy
            ? { phase: "ready", data: { ...previous.data, connection: "unavailable", protectedRanking: [] } }
            : { phase: "error", message: error instanceof Error && error.message ? error.message : "Market data is unavailable." });
        }).finally(() => {
          inFlight = false;
          if (refreshAfterFlight && !ctrl.signal.aborted) { refreshAfterFlight = false; run(); }
        });
    };
    const useSeed = seedMatches && seededKey.current !== requestKey && refresh === 0;
    if (useSeed) seededKey.current = requestKey;
    else run();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") run(); }, 15_000);
    // Server change events while the tab is hidden are covered by the refetch when it becomes visible again.
    const stopListening = listenForMarketChanges(() => { if (document.visibilityState === "visible") run(); });
    const resume = () => { if (document.visibilityState === "visible") run(); };
    document.addEventListener("visibilitychange", resume);
    return () => {
      generation += 1;
      ctrl.abort();
      window.clearInterval(timer);
      stopListening();
      document.removeEventListener("visibilitychange", resume);
    };
  }, [budget, refresh, strategy, requestKey, seedMatches, initial.data]);
  const configured = backendUrl();
  if (!configured.ok && state.phase === "loading") return { phase: "missing" as const, reason: configured.reason };
  return state.phase === "ready" && (state.data.requestedBudgetMicro !== budget.toString() || state.data.requestedStrategy !== strategy) ? { phase: "loading" as const } : state;
}
