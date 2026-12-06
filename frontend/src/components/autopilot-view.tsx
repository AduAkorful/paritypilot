"use client";

import Link from "next/link";
import { useState, useSyncExternalStore } from "react";
import { Shell } from "@/components/shell";
import { WalletDialogButton } from "@/components/wallet-dialog";
import { AUTOPILOT_MAX_FAILURES, autopilotSettingsProblem, autopilotStore, type AutopilotLogKind, type AutopilotMarkets, type AutopilotSettings, type AutopilotSide } from "@/lib/autopilot";
import { limitOrderStatusWord, limitOrderStore, type LimitOrderStatus } from "@/lib/limit-orders";
import { useLiveWallet } from "@/lib/live-session";
import { centsLabel } from "@/lib/outcome";
import { budgetInputText, budgetMessage, readBudget } from "@/lib/rows";
import { usdMicro } from "@/lib/money";
import { formatUtcShortDateTime } from "@/lib/time";
import { mandateStore } from "@/wallet/basket-mandate";

type Amount = "basketBudgetMicro" | "minProfitMicro" | "marketBudgetMicro" | "totalBudgetMicro";
const AMOUNTS: Array<{ key: Amount; label: string; help: string }> = [
  { key: "basketBudgetMicro", label: "Basket budget", help: "The most one basket may spend across its buys. A basket often spends less: the amount with the best minimum profit is chosen." },
  { key: "minProfitMicro", label: "Minimum profit", help: "Buy only when the least you would make after fees, if the market resolves normally, is at least this." },
  { key: "marketBudgetMicro", label: "Budget for one market", help: "The most auto-pilot may put into a single market each time it is turned on." },
  { key: "totalBudgetMicro", label: "Total budget", help: "The most auto-pilot may spend in all each time it is turned on. It stops buying when the next basket would pass this." },
];
const MARKETS: Array<{ value: AutopilotMarkets; label: string }> = [
  { value: "all", label: "All listed" },
  { value: "reviewed", label: "Reviewed only" },
  { value: "settled_creators", label: "Creator has settled before" },
];
const MARKET_HELP: Record<AutopilotMarkets, string> = {
  all: "Every listed market, including ones listed by the automatic onchain checks.",
  reviewed: "Only markets whose rules a person has read and approved.",
  settled_creators: "Only markets whose creator has named a winner on at least one earlier market. A basket pays only once the creator names a result.",
};
const LOG_WORD: Record<AutopilotLogKind, string> = { on: "On", off: "Off", started: "Buying", bought: "Bought", skipped: "Skipped", stopped: "Stopped", problem: "Problem", order: "Order" };
const ORDER_TONE: Partial<Record<LimitOrderStatus, string>> = { filling: " good", filled: " good", stopped: " warn", failed: " warn" };
const LOG_TONE: Partial<Record<AutopilotLogKind, string>> = { bought: " good", stopped: " warn", problem: " warn" };

export function AutopilotView() {
  const auto = useSyncExternalStore(autopilotStore.subscribe, autopilotStore.snapshot, autopilotStore.serverSnapshot);
  const { wallet } = useLiveWallet();
  const session = wallet.session;
  const guest = session?.kind === "guest" && session.connectionState === "connected";
  const { settings } = auto;
  const allOrders = useSyncExternalStore(limitOrderStore.subscribe, limitOrderStore.snapshot, limitOrderStore.serverSnapshot).orders;
  const orders = session ? allOrders.filter(order => order.wallet === session.publicKey) : [];
  // Amounts are typed as text; a field keeps what was typed until it parses.
  const [drafts, setDrafts] = useState<Partial<Record<Amount, string>>>({});
  const [accepted, setAccepted] = useState(false);
  const parsed = Object.fromEntries(AMOUNTS.map(({ key }) => [key, drafts[key] === undefined ? null : readBudget(drafts[key] ?? "")])) as Record<Amount, ReturnType<typeof readBudget> | null>;
  const fieldProblem = AMOUNTS.map(({ key }) => parsed[key]).find(result => result && !result.ok);
  const problem = fieldProblem && !fieldProblem.ok ? budgetMessage(fieldProblem.reason) : autopilotSettingsProblem(settings);
  const change = (next: AutopilotSettings) => autopilotStore.save(next);
  const type = (key: Amount, text: string) => {
    setDrafts({ ...drafts, [key]: text });
    const result = readBudget(text);
    if (result.ok) change({ ...settings, [key]: result.micro.toString() });
  };
  const yesPossible = settings.side !== "no";
  const ready = guest && problem === null && accepted && (!yesPossible || settings.acceptYesCancellation || settings.side === "both");
  const turnOn = () => {
    if (!ready || auto.on) return;
    autopilotStore.turnOn();
    autopilotStore.log("on", `Turned on: ${settings.side === "both" ? "YES or NO" : settings.side.toUpperCase()} baskets up to ${usdMicro(settings.basketBudgetMicro)} with a minimum profit of at least ${usdMicro(settings.minProfitMicro)}, ${usdMicro(settings.totalBudgetMicro)} in all.`);
  };
  const turnOff = () => {
    if (!auto.on) return;
    const running = auto.running;
    autopilotStore.turnOff();
    // No further buy is sent. One already sent cannot be recalled; the basket page shows where it ended.
    if (running && mandateStore.snapshot().mandate?.basketId === running.basketId) mandateStore.cancel();
    autopilotStore.log("off", running ? `Turned off while buying on ${running.name}. No further buys are sent.` : "Turned off.");
  };
  const state = !auto.on ? "Off" : auto.running ? "Buying" : "Watching";

  return (
    <Shell current="Autopilot">
      <div className="mk-head">
        <div>
          <h1 className="title">Auto-pilot</h1>
          <p className="sub"><span>Buys for you when your terms are met, while this tab is open: baskets that pay a minimum profit, and limit orders on single outcomes. Solana Devnet, test funds.</span></p>
        </div>
      </div>

      <div className="ap-grid">
      <div>
      <section className="card rules-card ap-card ap-status" aria-labelledby="ap-status-title" aria-live="polite">
        <div className="ac-rules-head">
          <h2 id="ap-status-title">{state === "Off" ? "Auto-pilot is off" : state === "Buying" ? "Buying a basket" : "Watching the markets"}</h2>
          <span className={`chip${auto.on ? " good" : ""}`}>{state}</span>
        </div>
        {auto.running ? (
          <p className="ap-line">{auto.running.side.toUpperCase()} basket on {auto.running.name}, up to {usdMicro(auto.running.budgetMicro)}. <Link href={`/basket/${auto.running.basketId}`}>Open the basket</Link></p>
        ) : auto.on ? (
          <p className="ap-line">Checking current quotes every few seconds. The first basket that meets your terms is bought without asking.</p>
        ) : (
          <p className="ap-line">Nothing is bought while it is off.</p>
        )}
        {auto.on ? <p className="ap-line num">Committed since it was turned on: {usdMicro(auto.ledger.committedMicro)} of {usdMicro(settings.totalBudgetMicro)}</p> : null}
        {!guest ? (
          <div className="banner warn ac-banner" role="status">
            <b>Auto-pilot needs the guest wallet.</b>
            <span>The guest wallet signs inside this page, so it can buy without a prompt.</span>
            <WalletDialogButton className="btn btn-ghost btn-sm">Open wallet</WalletDialogButton>
          </div>
        ) : null}
        {!auto.on ? (
          <label className="ap-check">
            <input type="checkbox" checked={accepted} onChange={event => setAccepted(event.target.checked)} />
            <span>Turning this on approves every buy auto-pilot makes within the limits below. A basket&rsquo;s buys run as separate trades: if one does not go through, the basket is incomplete and its result depends on which outcome wins.</span>
          </label>
        ) : null}
        <div className="ap-acts">
          {auto.on
            ? <button type="button" className="btn btn-primary" onClick={turnOff}>Turn off</button>
            : <button type="button" className="btn btn-buy" disabled={!ready} onClick={turnOn}>Turn on auto-pilot</button>}
          {!auto.on && problem ? <p className="ac-validation" role="status">{problem}</p> : null}
        </div>
        <ul className="ap-notes">
          <li>Keep this tab open. Reloading or closing it turns auto-pilot off.</li>
          <li>Every buy is priced again before it is sent and carries its own minimum. If a buy does not go through, the run stops and the basket waits for you in Portfolio.</li>
          <li>It turns itself off after {AUTOPILOT_MAX_FAILURES} baskets in a row do not complete, and it never finishes a part-bought basket at a loss.</li>
          <li>With real money, a gap like this is usually taken by trading bots first. Here it runs on Devnet with test funds only.</li>
        </ul>
      </section>

      <section className="card rules-card ac-rules ap-card" aria-labelledby="ap-terms-title">
        <div className="ac-rules-head"><h2 id="ap-terms-title">What it may buy</h2><span className="chip">{auto.on ? "Turn off to change" : "Saved in this browser"}</span></div>
        <fieldset disabled={auto.on} className="ap-fields">
          <div className="rule">
            <div><b id="ap-side-label">Basket side</b><small>A NO basket pays on every outcome that does not win; a YES basket pays on the winner.</small></div>
            <div className="segctl" role="group" aria-labelledby="ap-side-label">
              {(["no", "yes", "both"] as const satisfies readonly AutopilotSide[]).map(value => (
                <button key={value} type="button" aria-pressed={settings.side === value} onClick={() => change({ ...settings, side: value })}>{value === "both" ? "Either" : value.toUpperCase()}</button>
              ))}
            </div>
          </div>
          {yesPossible ? (
            <label className="ap-check">
              <input type="checkbox" checked={settings.acceptYesCancellation} onChange={event => change({ ...settings, acceptYesCancellation: event.target.checked })} />
              <span>I accept that a cancelled market pays a YES basket $0.00. Without this, only NO baskets are bought.</span>
            </label>
          ) : null}
          {AMOUNTS.map(({ key, label, help }) => (
            <div key={key} className="rule ac-rule-field">
              <div><label className="ac-rule-label" htmlFor={`ap-${key}`}>{label}</label><small id={`ap-${key}-help`}>{help}</small></div>
              <span className="ac-money"><span aria-hidden="true">$</span><input id={`ap-${key}`} inputMode="decimal" autoComplete="off" value={drafts[key] ?? budgetInputText(settings[key])} aria-describedby={`ap-${key}-help`} aria-invalid={parsed[key] !== null && !parsed[key]?.ok} onChange={event => type(key, event.target.value)} /></span>
            </div>
          ))}
          <div className="rule">
            <div><b id="ap-markets-label">Markets</b><small>{MARKET_HELP[settings.markets]}</small></div>
            <div className="segctl ap-seg-wrap" role="group" aria-labelledby="ap-markets-label">
              {MARKETS.map(({ value, label }) => (
                <button key={value} type="button" aria-pressed={settings.markets === value} onClick={() => change({ ...settings, markets: value })}>{label}</button>
              ))}
            </div>
          </div>
        </fieldset>
      </section>

      </div>
      <div>
      <section className="ap-log" id="orders" aria-labelledby="ap-orders-title">
        <div className="ac-rules-head"><h2 id="ap-orders-title">Limit orders</h2><span className="chip">Saved in this browser</span></div>
        {orders.length === 0 ? (
          <div className="card empty"><p>No orders yet. On a market, choose &ldquo;Back this outcome&rdquo;, then &ldquo;Limit order&rdquo;, to buy an outcome once its price drops to your limit. Orders work with auto-pilot on or off, while ParityPilot is open in this browser.</p><Link href="/scanner" className="btn btn-ghost btn-sm">Browse markets</Link></div>
        ) : (
          <ul className="mlist ac-plain-list">
            {orders.map(order => (
              <li key={order.id} className="card ap-entry">
                <span className={`chip${ORDER_TONE[order.status] ?? ""}`}>{limitOrderStatusWord[order.status]}</span>
                <div>
                  <p><b>{order.label}</b> on <Link href={`/market/${order.groupAddress}?back=${order.leg}`}>{order.marketName}</Link>: buy when $1.00 of payout costs <span className="num">{centsLabel(order.limitPricePpm)}</span> or less, with {usdMicro(order.atRiskMicro)} at risk{order.settledCreatorOnly ? ", only once the creator has named a result before" : ""}.
                    {order.filledPricePpm ? <> {order.status === "filled" ? "Filled" : "Matched"} at <span className="num">{centsLabel(order.filledPricePpm)}</span> by buying {order.filledRoute === "direct" ? "YES" : "NO on the others"}.</> : null}
                    {order.note ? ` ${order.note}` : ""}</p>
                  <small className="num">Placed {formatUtcShortDateTime(Math.floor(order.createdAtMs / 1000))}{order.status === "open" ? ` · expires when trading closes, ${formatUtcShortDateTime(order.endUnix)}` : ""}</small>
                </div>
                {order.status === "open" ? <button type="button" className="btn btn-ghost btn-sm" onClick={() => { limitOrderStore.cancel(order.id); autopilotStore.log("order", `Cancelled the limit order on ${order.label} (${order.marketName}).`); }}>Cancel</button>
                  : order.basketId ? <Link href={`/basket/${order.basketId}`} className="btn btn-ghost btn-sm">Open position</Link>
                  : <button type="button" className="btn btn-ghost btn-sm" onClick={() => limitOrderStore.remove(order.id)}>Remove</button>}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="ap-log" aria-labelledby="ap-log-title">
        <div className="ac-rules-head"><h2 id="ap-log-title">What it did</h2>{auto.log.length ? <button type="button" className="btn btn-ghost btn-sm" onClick={() => autopilotStore.clearLog()}>Clear</button> : null}</div>
        {auto.log.length === 0 ? (
          <div className="card empty"><p>Nothing yet. Every basket bought, skipped or stopped is listed here with the reason.</p></div>
        ) : (
          <ul className="mlist ac-plain-list">
            {auto.log.map((entry, index) => (
              <li key={`${entry.atMs}:${index}`} className="card ap-entry">
                <span className={`chip${LOG_TONE[entry.kind] ?? ""}`}>{LOG_WORD[entry.kind]}</span>
                <div><p>{entry.text}</p><small className="num">{formatUtcShortDateTime(Math.floor(entry.atMs / 1000))}</small></div>
                {entry.href ? <Link href={entry.href} className="btn btn-ghost btn-sm">{entry.href === "/positions" ? "Open Portfolio" : "Open basket"}</Link> : null}
              </li>
            ))}
          </ul>
        )}
      </section>
      </div>
      </div>
    </Shell>
  );
}
