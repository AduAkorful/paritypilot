"use client";

import Link from "next/link";
import { useState } from "react";
import { validOpportunityBudget, type AlertSettings } from "@paritypilot/domain";
import { useLiveWallet } from "@/lib/live-session";
import { backendUrl } from "@/lib/backend";
import { usePurpose } from "@/lib/purpose";
import { useActionScope } from "@/lib/action-scope";
import { budgetInputText, budgetMessage, readBudget } from "@/lib/rows";
import { signedUsdMicro, usdMicro } from "@/lib/money";
import { formatUtcDateTime, unixFromIso } from "@/lib/time";
import { WalletDialogButton } from "@/components/wallet-dialog";
import { isSolanaAddress } from "@/lib/solana-address";
import { acknowledgeInboxItems, readAlertPreferences, readWalletInbox, saveAlertPreferences, updatePushSubscription } from "@/wallet/inbox-client";

const sessionKey = (wallet: ReturnType<typeof useLiveWallet>["wallet"]) => `${wallet.session?.kind}:${wallet.session?.publicKey}`;

/** The connected wallet's notices. Shown in the notifications modal. */
export function NoticesPanel({ onOpenSettings, onNavigate }: { onOpenSettings: () => void; onNavigate: () => void }) {
  const { wallet } = useLiveWallet();
  return <NoticesSession key={sessionKey(wallet)} onOpenSettings={onOpenSettings} onNavigate={onNavigate} />;
}

function NoticesSession({ onOpenSettings, onNavigate }: { onOpenSettings: () => void; onNavigate: () => void }) {
  const { wallet, matches } = useLiveWallet();
  const beginAction = useActionScope();
  const [cursor, setCursor] = useState<string>();
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const configured = backendUrl();
  const inbox = usePurpose("notifications", `inbox:${cursor ?? ""}`, session => readWalletInbox(session, cursor), revision, { keepDataOnError: true });

  const acknowledge = async (id: string) => {
    if (!configured.ok || !wallet.session || busy) return;
    const signal = beginAction();
    const { publicKey, kind } = wallet.session;
    setBusy(true);
    setError(null);
    try {
      await acknowledgeInboxItems({
        backend: configured.origin, wallet: publicKey, signal,
        isCurrent: matches(publicKey, kind), browser: kind !== "guest", sign: wallet.signNotificationMessage,
      }, [id]);
      setRevision(value => value + 1);
    } catch (cause) {
      if (!signal.aborted) setError(cause instanceof Error ? cause.message : "The notice could not be marked read.");
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  };
  const page = inbox.state.phase === "ready" ? inbox.state.data : null;
  const summary = !page ? "Notices about your baskets and the markets you hold"
    : page.unread ? `${page.unread} unread` : "You are up to date";
  return (
    <div className="ac-notices">
      <p className="ac-panel-sub">{summary}</p>
      {inbox.gate === "no_backend" || inbox.gate === "network_refused" ? (
        <div className={`banner ${inbox.gate === "no_backend" ? "bad" : "warn"} ac-banner`} role="status">
          <b>{inbox.gate === "no_backend" ? "Notifications are not connected." : "Solana Devnet only."}</b><span>{inbox.message}</span>
          {inbox.gate === "no_backend" ? null : <WalletDialogButton className="btn btn-ghost btn-sm">Open wallet</WalletDialogButton>}
        </div>
      ) : null}
      {error ? <div className="banner warn ac-banner" role="status"><b>That did not go through.</b><span>{error}</span></div> : null}
      {inbox.state.phase === "error" ? <div className="banner bad ac-banner" role="status"><b>Notices could not be loaded.</b><span>{inbox.state.message}</span></div> : null}
            {inbox.gate === "no_wallet" || inbox.gate === "wrong_network" ? (
              <div className="card empty ac-empty">
                <h3>{inbox.gate === "wrong_network" ? "Your wallet is on another network" : "Connect a wallet to see its notices"}</h3>
                <p>{inbox.gate === "wrong_network" ? "Switch your wallet to Solana Devnet to see its notices." : "Notices are kept per wallet: a basket that needs a decision, a market that settled, a payout that arrived."}</p>
                <WalletDialogButton className="btn btn-primary">{inbox.gate === "wrong_network" ? "Switch wallet network" : "Connect wallet"}</WalletDialogButton>
              </div>
            ) : null}
            {inbox.state.phase === "loading" ? (
              <div className="mlist" role="status" aria-label="Reading notices">
                {[0, 1, 2].map(index => <div key={index} className="card notice skel"><span /><div><i style={{ width: "55%" }} /><i style={{ width: "80%", height: 10 }} /></div></div>)}
              </div>
            ) : null}
            {inbox.state.phase === "ready" && inbox.state.refreshError ? (
              <div className="banner warn ac-banner" role="status"><b>The last update failed.</b><span>Retrying. Showing the notices loaded before.</span></div>
            ) : null}
            {inbox.state.phase === "ready" && inbox.state.data.notifications.length === 0 ? (
              <div className="card empty ac-empty">
                <h3>No notices yet</h3>
                <p>When a basket of yours needs a decision, a market you hold settles, or a rule you set matches, it shows up here.</p>
                <button type="button" className="btn btn-ghost" onClick={onOpenSettings}>Set up an alert</button>
              </div>
            ) : null}
            {inbox.state.phase === "ready" && inbox.state.data.notifications.length > 0 ? (
              <ul className="mlist ac-plain-list">
                {inbox.state.data.notifications.map((item) => {
                  const destination = noticeDestination(item.href);
                  return (
                    <li key={item.id} className={`card notice${item.readAt ? "" : " new"}`}>
                      <i className={`ndot${item.severity === "critical" ? " ac-critical" : item.severity === "warning" ? " warn" : item.readAt ? "" : " ac-unread"}`} aria-hidden="true" />
                      <div>
                        <h3 className={item.severity === "critical" ? "loss" : undefined}>{item.title}{item.readAt ? null : <span className="sr-only"> (unread)</span>}</h3>
                        <p>{item.message}</p>
                        <small>Received {formatUtcDateTime(unixFromIso(item.createdAt))}</small>
                      </div>
                      <div className="ac-notice-acts">
                        <Link href={destination} className="btn btn-ghost btn-sm" onClick={onNavigate}>{noticeAction(destination)}</Link>
                        {!item.readAt ? <button type="button" disabled={busy} className="ac-linkbtn" onClick={() => void acknowledge(item.id)}>Mark as read</button> : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            ) : null}
            {page?.nextCursor || cursor ? (
              <div className="ac-pager">
                {page?.nextCursor ? <button type="button" className="btn btn-ghost btn-sm" onClick={() => setCursor(page.nextCursor ?? undefined)}>Older notices</button> : null}
                {cursor ? <button type="button" className="btn btn-ghost btn-sm" onClick={() => setCursor(undefined)}>Newest notices</button> : null}
              </div>
            ) : null}
    </div>
  );
}

/** Alert rules for the connected wallet. Shown in the settings modal. */
export function AlertSettingsPanel({ requestedBudget, onDraftBudget }: {
  requestedBudget: string | null;
  /** Remembers a budget picked before a wallet is connected, so it survives the reload that connecting causes. */
  onDraftBudget: (budget: string | null) => void;
}) {
  const { wallet } = useLiveWallet();
  return <SettingsSession key={sessionKey(wallet)} requestedBudget={requestedBudget} onDraftBudget={onDraftBudget} />;
}

function SettingsSession({ requestedBudget: rawRequestedBudget, onDraftBudget }: { requestedBudget: string | null; onDraftBudget: (budget: string | null) => void }) {
  const { wallet, matches } = useLiveWallet();
  const beginAction = useActionScope();
  const [busy, setBusy] = useState(false);
  const configured = backendUrl();
  const alerts = usePurpose("alerts", "alerts", (session) => readAlertPreferences(session));

  const [draft, setDraft] = useState<AlertSettings | null>(null);
  const [budgetDraft, setBudgetDraft] = useState<string | null>();
  const [customBudget, setCustomBudget] = useState<string | null>(null);
  const [sideDraft, setSideDraft] = useState<AlertSettings["opportunityStrategy"]>();
  const [thresholdInput, setThresholdInput] = useState<string | null>(null);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pushBusy, setPushBusy] = useState(false);
  const requestedBudget = validOpportunityBudget(rawRequestedBudget) ? rawRequestedBudget : null;
  const savedSettings = alerts.state.phase === "ready" ? alerts.state.data : null;
  const base = draft ?? savedSettings;
  const formBase: AlertSettings = base ?? {
    opportunityStrategy: "no",
    cutoffAlerts: true,
    qualityAlerts: true,
    opportunityBudgetMicro: null,
    minimumSurplusMicro: null,
    browserPushEnabled: false,
  };
  const chosenBudget = budgetDraft !== undefined ? budgetDraft : requestedBudget ?? base?.opportunityBudgetMicro ?? null;
  const parsedCustom = customBudget === null ? null : readBudget(customBudget);
  const invalidCustom = parsedCustom !== null && !parsedCustom.ok;
  const budget = parsedCustom === null ? chosenBudget : parsedCustom.ok ? parsedCustom.micro.toString() : null;
  const side = sideDraft ?? formBase.opportunityStrategy ?? "no";
  const savedThreshold = budget && budget === base?.opportunityBudgetMicro ? base.minimumSurplusMicro : null;
  const settings = {
    ...formBase, opportunityBudgetMicro: budget, opportunityStrategy: side,
    minimumSurplusMicro: !budget ? null : thresholdInput === null ? savedThreshold : parseSurplus(thresholdInput),
  };
  const previewThreshold = thresholdInput === null ? savedThreshold : parseSurplus(thresholdInput);
  const carryBudgetThroughConnect = (value: string | null) => {
    if (!wallet.session) onDraftBudget(value);
  };
  const chooseBudget = (value: string | null) => {
    carryBudgetThroughConnect(value);
    setCustomBudget(null);
    setBudgetDraft(value);
    setThresholdInput(null);
    setSavedMessage(null);
  };

  const save = async () => {
    if (invalidCustom || !settings || !configured.ok || wallet.session?.connectionState !== "connected" || busy) return;
    if (settings.opportunityBudgetMicro && (!settings.minimumSurplusMicro || BigInt(settings.minimumSurplusMicro) <= 0n || BigInt(settings.minimumSurplusMicro) >= BigInt(settings.opportunityBudgetMicro))) {
      setError("Enter a minimum profit greater than zero and below the selected budget.");
      return;
    }
    const signal = beginAction();
    setBusy(true);
    const publicKey = wallet.session.publicKey;
    const kind = wallet.session.kind;
    try {
      const saved = await saveAlertPreferences({
        backend: configured.origin, wallet: publicKey, signal,
        isCurrent: matches(publicKey, kind), browser: kind !== "guest",
        sign: wallet.signAlertSettingsMessage,
      }, settings);
      setDraft({ opportunityStrategy: saved.opportunityStrategy, cutoffAlerts: saved.cutoffAlerts, qualityAlerts: saved.qualityAlerts, opportunityBudgetMicro: saved.opportunityBudgetMicro, minimumSurplusMicro: saved.minimumSurplusMicro, browserPushEnabled: saved.browserPushEnabled });
      if (requestedBudget) onDraftBudget(null);
      setBudgetDraft(saved.opportunityBudgetMicro);
      setCustomBudget(null);
      setSideDraft(saved.opportunityStrategy);
      setThresholdInput(null);
      setError(null);
      setSavedMessage("Alert settings saved.");
    } catch (cause) {
      if (!signal.aborted) setError(cause instanceof Error ? cause.message : "The preferences were not saved.");
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  };
  const setBrowserPush = async (enable:boolean) => {
    if(!configured.ok||!wallet.session||pushBusy)return;
    const session=wallet.session,signal=beginAction();setPushBusy(true);setError(null);
    try{
      if(!("serviceWorker" in navigator)||!("PushManager" in window)||!("Notification" in window))throw new Error("Browser notifications are unavailable here.");
      let registration: ServiceWorkerRegistration;
      try {
        registration = await navigator.serviceWorker.register("/sw.js");
      } catch (cause) {
        const hostname = window.location.hostname;
        const loopback = hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
        if (loopback && window.location.protocol === "https:") {
          throw new Error("This browser does not trust the local HTTPS certificate, so it cannot load browser notifications. Use a trusted local certificate for this app, then retry. Inbox alerts remain available.");
        }
        throw new Error(cause instanceof Error ? `Browser notifications could not start: ${cause.message}` : "Browser notifications could not start.");
      }
      let subscription=await registration.pushManager.getSubscription();
      if(enable){
        if(Notification.permission!=="granted"){const permission=await Notification.requestPermission();if(permission!=="granted")throw new Error("Browser notification permission was not granted.");}
        const key=process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;if(!key)throw new Error("Browser push is not configured.");
        subscription??=await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:decodeKey(key)});
      }
      const saved=await updatePushSubscription({backend:configured.origin,wallet:session.publicKey,signal,isCurrent:matches(session.publicKey,session.kind),browser:session.kind!=="guest",sign:wallet.signAlertSettingsMessage},enable?"push_subscribe":"push_unsubscribe",subscription);
      if(!enable)await subscription?.unsubscribe();
      setDraft(settings?{...settings,browserPushEnabled:saved.browserPushEnabled}:null);
    }catch(cause){if(!signal.aborted)setError(cause instanceof Error?cause.message:"Browser notifications could not be updated.");}
    finally{if(!signal.aborted)setPushBusy(false);}
  };
  const connected = wallet.session?.connectionState === "connected";
  return (
    <div className="ac-settings">
      {alerts.gate === "no_backend" || alerts.gate === "network_refused" || alerts.gate === "wrong_network" ? (
        <div className={`banner ${alerts.gate === "no_backend" ? "bad" : "warn"} ac-banner`} role="status">
          <b>{alerts.gate === "no_backend" ? "Alerts are not connected." : "Solana Devnet only."}</b><span>{alerts.message}</span>
          {alerts.gate === "no_backend" ? null : <WalletDialogButton className="btn btn-ghost btn-sm">Open wallet</WalletDialogButton>}
        </div>
      ) : null}
      {error ? <div className="banner warn ac-banner" role="status"><b>That did not go through.</b><span>{error}</span></div> : null}
      {alerts.state.phase === "error" ? <div className="banner bad ac-banner" role="status"><b>Alert settings could not be loaded.</b><span>{alerts.state.message}</span></div> : null}
        <section className="rules-card ac-rules" aria-labelledby="alert-rule-title">
          <div className="ac-rules-head"><h2 id="alert-rule-title">Tell me when a basket becomes profitable</h2><span className={`chip${base ? " good" : ""}`}>{base ? "Saved preferences" : "Draft · not saved"}</span></div>
          <div className="rule">
            <div><b id="alert-side-label">Basket side</b><small>Which basket to watch.</small></div>
            <div className="segctl" role="group" aria-labelledby="alert-side-label">
              {(["both", "yes", "no"] as const).map(value => (
                <button key={value} type="button" aria-pressed={side === value} onClick={() => { setSideDraft(value); setSavedMessage(null); }}>{value === "both" ? "Either" : value.toUpperCase()}</button>
              ))}
            </div>
          </div>
          <div className="rule ac-rule-field">
            <div><label className="ac-rule-label" htmlFor="opportunity-budget">Basket budget</label><small id="opportunity-budget-help">The amount to spend across the buys of a basket when checking quotes. It is what you spend, not a profit target.</small></div>
            <div className="ac-budget">
              <span className="ac-money"><span aria-hidden="true">$</span><input id="opportunity-budget" inputMode="decimal" autoComplete="off" placeholder="Amount" value={customBudget ?? (budget ? budgetInputText(budget) : "")} aria-describedby="opportunity-budget-help" aria-invalid={invalidCustom && customBudget !== ""} onChange={event => { const value = event.target.value; const result = readBudget(value); setCustomBudget(value); carryBudgetThroughConnect(result.ok ? result.micro.toString() : null); setSavedMessage(null); }} /></span>
              <button type="button" className="btn btn-ghost btn-sm ac-off" aria-pressed={!budget} onClick={() => chooseBudget(null)}>Off</button>
            </div>
            {invalidCustom && customBudget !== "" && parsedCustom && !parsedCustom.ok ? <p className="ac-validation" role="status">{budgetMessage(parsedCustom.reason)}</p> : null}
            {requestedBudget && budgetDraft === undefined ? <p className="ac-validation ac-quiet">This budget is a draft. Save settings to turn the rule on.</p> : null}
          </div>
          {budget || (customBudget !== null && customBudget !== "") ? (
            <div className="rule ac-rule-field">
              <div><label className="ac-rule-label" htmlFor="minimum-surplus">Minimum profit</label><small id="minimum-surplus-help">The least you would make after fees if the market resolves normally.</small></div>
              <span className="ac-money"><span aria-hidden="true">$</span><input id="minimum-surplus" inputMode="decimal" autoComplete="off" value={thresholdInput ?? (savedThreshold ? budgetInputText(savedThreshold) : "")} aria-describedby="minimum-surplus-help" onChange={event => { setThresholdInput(event.target.value); setSavedMessage(null); }} /></span>
            </div>
          ) : null}
          <div className="ac-preview" aria-live="polite">
            <b>When this rule matches</b>
            {settings?.opportunityBudgetMicro
              ? <p>You hear about {side === "both" ? "a YES or NO basket" : `a ${side.toUpperCase()} basket`} on {usdMicro(settings.opportunityBudgetMicro)} with a minimum profit of at least {previewThreshold ? signedUsdMicro(previewThreshold) : "a valid amount"}. Quotes are checked fresh, and the notice opens a current quote.</p>
              : <p>Choose a budget and a minimum profit to preview the rule. Notices about your own baskets are always sent.</p>}
          </div>
          {!base ? (
            <div className="ac-access">
              <p>{wallet.session ? "Loading saved preferences. Your edits stay a draft until then." : "Connect a wallet to save this rule. You can set it up first."}</p>
              {!wallet.session ? <WalletDialogButton className="btn btn-primary btn-sm">Connect wallet</WalletDialogButton> : null}
            </div>
          ) : null}

          <h3 className="ac-group">Also tell me when</h3>
          <div className="rule">
            <div><b id="cutoff-label">A market I hold is about to close</b><small>Cutoff notices: sent within an hour of the trading cutoff.</small></div>
            <button type="button" className="switch" role="switch" aria-checked={settings.cutoffAlerts} aria-labelledby="cutoff-label" onClick={() => setDraft({ ...settings, cutoffAlerts: !settings.cutoffAlerts })} />
          </div>
          <div className="rule">
            <div><b id="quality-label">A market I hold needs review</b><small>Quality notices: sent when a tracked market has an integrity warning.</small></div>
            <button type="button" className="switch" role="switch" aria-checked={settings.qualityAlerts} aria-labelledby="quality-label" onClick={() => setDraft({ ...settings, qualityAlerts: !settings.qualityAlerts })} />
          </div>

          <h3 className="ac-group">Where</h3>
          <div className="rule"><div><b>In ParityPilot</b><small>Always on. Notices stay under the bell even if browser notifications are off or denied.</small></div><span className="chip good">On</span></div>
          <div className="rule ac-rule-field">
            <div><b>Browser notifications</b><small>Optional. Your browser will ask for permission.</small></div>
            <span className={`chip${settings.browserPushEnabled ? " good" : ""}`}>{settings.browserPushEnabled ? "On" : "Off"}</span>
            <div className="ac-push">
              <button type="button" className="btn btn-ghost btn-sm" disabled={pushBusy || busy || !connected} onClick={() => void setBrowserPush(true)}>{pushBusy ? "Updating…" : "Turn on for this browser"}</button>
              <button type="button" className="btn btn-ghost btn-sm" disabled={pushBusy || busy || !connected} onClick={() => void setBrowserPush(false)}>Remove this browser</button>
            </div>
          </div>

          <div className="ac-save">
            <div>
              <p role="status">{savedMessage ?? (!configured.ok ? configured.reason : !wallet.session ? "Connect a wallet to save this rule." : "Settings are tied to this wallet.")}</p>
              <small>The amount is checked against fresh market quotes. It is not a profit target.</small>
            </div>
            <button type="button" className="btn btn-primary" disabled={busy || invalidCustom || !configured.ok || !connected} onClick={() => void save()}>{busy ? "Saving…" : savedMessage ? "Saved" : "Save settings"}</button>
          </div>
        </section>
    </div>
  );
}

function parseSurplus(value: string): string | null {
  if (!/^\d{1,3}(?:\.\d{0,6})?$/.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  return (BigInt(whole!) * 1_000_000n + BigInt(fraction.padEnd(6, "0"))).toString();
}

function decodeKey(value:string):ArrayBuffer{const padded=value.replaceAll("-","+").replaceAll("_","/").padEnd(Math.ceil(value.length/4)*4,"=");return Uint8Array.from(atob(padded),character=>character.charCodeAt(0)).buffer as ArrayBuffer;}

function noticeDestination(href: string) {
  const base = "https://paritypilot.invalid";
  let url: URL;
  try {
    if (!href.startsWith("/") || href.startsWith("//") || href.includes("\\")) return "/positions";
    url = new URL(href, base);
  } catch {
    return "/positions";
  }
  if (url.origin !== base) return "/positions";
  if (url.pathname.startsWith("/size/")) {
    const group = url.pathname.slice("/size/".length);
    const budget = url.searchParams.get("budget");
    const strategy = url.searchParams.get("strategy");
    try {
      if (!isSolanaAddress(group) || !validOpportunityBudget(budget) ||
          [...url.searchParams.keys()].some(key => key !== "budget" && key !== "strategy") ||
          url.searchParams.getAll("budget").length !== 1 || url.searchParams.getAll("strategy").length > 1 ||
          (strategy !== null && strategy !== "yes" && strategy !== "no")) return "/positions";
      // Sizing now happens in the buy ticket on the market page.
      return `/market/${group}?budget=${budget}${strategy ? `&strategy=${strategy}` : ""}`;
    } catch {
      return "/positions";
    }
  }
  if (url.pathname === "/baskets") return basketDestination(url.hash.slice(1));
  if (url.pathname === "/progress" || url.pathname === "/recover") return basketDestination(url.searchParams.get("id") ?? "");
  if (url.pathname.startsWith("/basket/")) return basketDestination(url.pathname.slice("/basket/".length));
  if (url.pathname.startsWith("/catalog/")) return `/market/${url.pathname.slice("/catalog/".length)}`;
  if (url.pathname === "/settlement") {
    const leg = url.searchParams.get("legIndex");
    if (leg) url.searchParams.set("leg", leg);
    url.searchParams.delete("legIndex");
    return `/settle${url.search}`;
  }
  return ["/settle", "/positions"].includes(url.pathname) || url.pathname.startsWith("/market/")
    ? `${url.pathname}${url.search}` : "/positions";
}

/** A basket notice opens that basket's page; without a usable id it opens the portfolio. */
function basketDestination(id: string) {
  return /^[A-Za-z0-9_-]{1,128}$/.test(id) ? `/basket/${id}` : "/positions";
}

function noticeAction(destination: string) {
  if (destination.startsWith("/market/")) return destination.includes("budget=") ? "See current quote" : "Open market";
  if (destination.startsWith("/basket/")) return "Open basket";
  if (destination.startsWith("/settle")) return "Open payout";
  if (destination.startsWith("/positions")) return "Open portfolio";
  return "Open";
}
