"use client";

import Link from "next/link";
import { WalletDialogButton } from "@/components/wallet-dialog";
import { useState } from "react";
import { MAX_BUDGET_MICRO, PRESET_BUDGETS_MICRO, validOpportunityBudget, type AlertSettings } from "@paritypilot/domain";
import { Shell } from "@/components/shell";
import { useLiveWallet } from "@/lib/live-session";
import { backendUrl } from "@/lib/backend";
import { usePurpose } from "@/lib/purpose";
import { useActionScope } from "@/lib/action-scope";
import { readBudget } from "@/lib/rows";
import { isSolanaAddress } from "@/lib/solana-address";
import { acknowledgeInboxItems, readAlertPreferences, readWalletInbox, saveAlertPreferences, updatePushSubscription } from "@/wallet/inbox-client";

export function InboxView({ initialTab = "notices", requestedBudget = null }: {
  initialTab?: "notices" | "settings";
  requestedBudget?: string | null;
}) {
  const { wallet } = useLiveWallet();
  return <InboxSession key={`${wallet.session?.kind}:${wallet.session?.publicKey}`} initialTab={initialTab} requestedBudget={requestedBudget} />;
}

function InboxSession({ initialTab, requestedBudget: rawRequestedBudget }: { initialTab: "notices" | "settings"; requestedBudget: string | null }) {
  const [tab, setTab] = useState<"notices" | "settings">(initialTab);
  const { wallet, matches } = useLiveWallet();
  const beginAction = useActionScope();
  const [cursor, setCursor] = useState<string>();
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const configured = backendUrl();
  const inbox = usePurpose("notifications", tab === "notices" ? `inbox:${cursor ?? ""}:${revision}` : null, session => readWalletInbox(session, cursor));
  const alerts = usePurpose("alerts", tab === "settings" ? "alerts" : null, (session) => readAlertPreferences(session));
  const [draft, setDraft] = useState<AlertSettings | null>(null);
  const [budgetDraft, setBudgetDraft] = useState<string | null>();
  const [customBudget, setCustomBudget] = useState<string | null>(null);
  const [sideDraft, setSideDraft] = useState<AlertSettings["opportunityStrategy"]>();
  const [thresholdInput, setThresholdInput] = useState<string | null>(null);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pushBusy, setPushBusy] = useState(false);
  const requestedBudget = initialTab === "settings" && validOpportunityBudget(rawRequestedBudget) ? rawRequestedBudget : null;
  const savedSettings = alerts.state.phase === "ready" ? alerts.state.data : null;
  const base = draft ?? savedSettings;
  const chosenBudget = budgetDraft !== undefined ? budgetDraft : requestedBudget ?? base?.opportunityBudgetMicro ?? null;
  const parsedCustom = customBudget === null ? null : readBudget(customBudget);
  const usingCustom = customBudget !== null || (chosenBudget !== null && !isPreset(chosenBudget));
  const invalidCustom = parsedCustom !== null && !parsedCustom.ok;
  const budget = parsedCustom === null ? chosenBudget : parsedCustom.ok ? parsedCustom.micro.toString() : null;
  const side = sideDraft ?? base?.opportunityStrategy ?? "no";
  const savedThreshold = budget && budget === base?.opportunityBudgetMicro ? base.minimumSurplusMicro : null;
  const settings = base ? {
    ...base, opportunityBudgetMicro: budget, opportunityStrategy: side,
    minimumSurplusMicro: !budget ? null : thresholdInput === null ? savedThreshold : parseSurplus(thresholdInput),
  } : null;
  const carryBudgetThroughConnect = (value: string | null) => {
    if (!wallet.session) {
      const query = new URLSearchParams({ tab: "settings" });
      if (value) query.set("budget", value);
      window.history.replaceState(null, "", `/inbox?${query}`);
    }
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
      setError("Enter a minimum protected surplus greater than zero and below the selected budget.");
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
      if (requestedBudget) window.history.replaceState(null, "", "/inbox?tab=settings");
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
  const page = inbox.state.phase === "ready" ? inbox.state.data : null;
  const access = tab === "notices" ? inbox : alerts;
  return (
    <Shell current="Alerts" step="start">
      <div className="max-w-3xl">
        <h1 className="text-4xl font-medium tracking-tight">Alerts</h1>
        <p className="mt-3 text-sm text-muted">Review wallet notices and manage opportunity notifications.</p>
        <div className="mt-6 flex gap-5 border-b border-line" role="group" aria-label="Alerts sections"><button type="button" aria-pressed={tab === "notices"} onClick={() => setTab("notices")} className="border-b-2 border-transparent pb-3 text-sm text-muted aria-pressed:border-rule aria-pressed:text-ink">Notices</button><button type="button" aria-pressed={tab === "settings"} onClick={() => setTab("settings")} className="border-b-2 border-transparent pb-3 text-sm text-muted aria-pressed:border-rule aria-pressed:text-ink">Settings</button></div>
        {access.message && wallet.session ? <p className="mt-4 text-sm text-muted">{access.message}</p> : null}
        {!wallet.session ? <WalletDialogButton className="mt-4 inline-block text-sm text-rule">Connect wallet</WalletDialogButton> : null}
        {tab === "notices" ? <>
        {inbox.state.phase === "ready" && inbox.state.data.notifications.length === 0 ? <p className="mt-6 text-sm text-muted">The inbox is empty.</p> : null}
        {page ? <p className="mt-4 text-sm">{page.unread} unread</p> : null}
        {inbox.state.phase === "ready" ? (
          <ul className="mt-6">
            {inbox.state.data.notifications.map((item) => (
              <li key={item.id} className="border-t border-line py-4">
                <p className={item.severity === "critical" ? "text-short" : ""}>{item.title}</p>
                <p className="mt-1 text-sm text-muted">{item.message}</p>
                <p className="mt-2 text-xs text-muted">Received {new Date(item.createdAt).toLocaleString()}</p>
                <Link href={noticeDestination(item.href)} className="mr-4 text-sm text-rule">{item.href.startsWith("/size/") ? "View current quote" : "Open notice"}</Link>
                {!item.readAt ? <button type="button" disabled={busy} className="text-sm text-rule" onClick={() => void acknowledge(item.id)}>Mark read</button> : null}
              </li>
            ))}
          </ul>
        ) : null}
        {page?.nextCursor ? <button type="button" className="mt-4 text-sm text-rule" onClick={() => setCursor(page.nextCursor ?? undefined)}>Older notices</button> : null}
        {cursor ? <button type="button" className="ml-4 text-sm text-rule" onClick={() => setCursor(undefined)}>Newest notices</button> : null}
        </> : null}
        {tab === "settings" ? (
          <div className="mt-8 space-y-6 text-sm">
          <fieldset className="min-w-0 space-y-3">
            <legend className="text-base font-medium">Opportunity budget</legend>
            <p className="text-muted">We check the exact amount you choose. The current app-set Devnet cap is {MAX_BUDGET_MICRO / 1_000_000n} mUSDC; this is provisional and does not represent market liquidity.</p>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
              <AlertOption name="opportunity-budget" value="" selected={!usingCustom && budget === null} onSelect={() => chooseBudget(null)}>Off</AlertOption>
              {PRESET_BUDGETS_MICRO.map(amount => <AlertOption key={amount} name="opportunity-budget" value={amount.toString()} selected={!usingCustom && budget === amount.toString()} onSelect={() => chooseBudget(amount.toString())}>{amount / 1_000_000n} mUSDC</AlertOption>)}
              <AlertOption name="opportunity-budget" value="custom" selected={usingCustom} onSelect={() => {
                setCustomBudget("");
                setThresholdInput(null);
                setSavedMessage(null);
              }}>Custom</AlertOption>
            </div>
            {usingCustom ? <label className="block">
              Custom budget (mUSDC)
              <input className="mt-2 block w-full max-w-xs rounded border border-line bg-paper p-2" inputMode="decimal"
                value={customBudget ?? (budget ? String(Number(budget) / 1_000_000) : "")}
                aria-invalid={invalidCustom && customBudget !== ""}
                onChange={event => {
                  const value = event.target.value;
                  const result = readBudget(value);
                  setCustomBudget(value);
                  carryBudgetThroughConnect(result.ok ? result.micro.toString() : null);
                  setSavedMessage(null);
                }} />
            </label> : null}
            {invalidCustom && customBudget !== "" ? <p className="text-held" role="status">Enter 0.000003 to {MAX_BUDGET_MICRO / 1_000_000n} mUSDC with up to six decimal places.</p> : null}
            {requestedBudget && budgetDraft === undefined ? <p className="text-muted">This budget is a draft. Save settings to enable the rule.</p> : null}
          </fieldset>
          {budget ? <>
            <fieldset className="min-w-0 space-y-2"><legend className="font-medium">Basket side</legend><div className="grid grid-cols-3 gap-2">
              {(["no", "yes", "both"] as const).map(value => <AlertOption key={value} name="opportunity-side" value={value} selected={side === value} onSelect={() => { setSideDraft(value); setSavedMessage(null); }}>{value === "both" ? "Either" : value.toUpperCase()}</AlertOption>)}
            </div></fieldset>
            <label className="block">Minimum protected surplus (mUSDC)<input className="mt-2 block w-full max-w-xs rounded border border-line bg-paper p-2" inputMode="decimal" value={thresholdInput ?? (savedThreshold ? (Number(savedThreshold) / 1_000_000).toString() : "")} onChange={event => { setThresholdInput(event.target.value); setSavedMessage(null); }} /></label>
          </> : null}
          {!base ? <p className="text-muted">{wallet.session ? "Loading saved preferences." : "Connect a wallet to save your alert settings."}</p> : null}
          {settings ? <fieldset className="space-y-3">
            <legend className="text-base font-medium">Optional notices</legend>
            <label className="flex items-center gap-3"><input type="checkbox" checked={settings.cutoffAlerts} onChange={(event) => setDraft({ ...settings, cutoffAlerts: event.target.checked })} /> Cutoff</label>
            <label className="flex items-center gap-3"><input type="checkbox" checked={settings.qualityAlerts} onChange={(event) => setDraft({ ...settings, qualityAlerts: event.target.checked })} /> Quality</label>
            <div><p>Browser notifications</p><p className="mt-1 text-muted">The inbox remains available regardless of browser permission. This browser’s subscription status is not currently verified.</p><div className="mt-2 flex flex-wrap gap-2"><button type="button" disabled={pushBusy||busy} className="rounded-xl border border-line px-3 py-2" onClick={()=>void setBrowserPush(true)}>Enable browser notifications</button><button type="button" disabled={pushBusy||busy} className="rounded-xl border border-line px-3 py-2" onClick={()=>void setBrowserPush(false)}>Remove this browser</button></div></div>
          </fieldset> : null}
          <button type="button" className="rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper disabled:opacity-50" disabled={busy || invalidCustom || !settings || wallet.session?.connectionState !== "connected"} onClick={() => void save()}>Save preferences</button>
          {savedMessage ? <p role="status" className="text-rule">{savedMessage}</p> : null}
          </div>
        ) : null}
        {error ? <p className="mt-3 text-sm text-held">{error}</p> : null}
        {inbox.state.phase === "error" ? <p className="mt-3 text-sm text-held">{inbox.state.message}</p> : null}
        {alerts.state.phase === "error" ? <p className="mt-3 text-sm text-held">{alerts.state.message}</p> : null}
      </div>
    </Shell>
  );
}

function AlertOption({ name, value, selected, onSelect, children }: { name: string; value: string; selected: boolean; onSelect: () => void; children: React.ReactNode }) {
  return <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-line px-3 py-2.5 has-checked:border-rule has-checked:bg-rule/10">
    <input type="radio" name={name} value={value} checked={selected} onChange={onSelect} className="accent-rule" />{children}
  </label>;
}

function isPreset(value: string) {
  return PRESET_BUDGETS_MICRO.some(amount => amount.toString() === value);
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
    if (!href.startsWith("/") || href.startsWith("//") || href.includes("\\")) return "/inbox";
    url = new URL(href, base);
  } catch {
    return "/inbox";
  }
  if (url.origin !== base) return "/inbox";
  if (url.pathname.startsWith("/size/")) {
    const group = url.pathname.slice("/size/".length);
    const budget = url.searchParams.get("budget");
    const strategy = url.searchParams.get("strategy");
    try {
      if (!isSolanaAddress(group) || !validOpportunityBudget(budget) ||
          [...url.searchParams.keys()].some(key => key !== "budget" && key !== "strategy") ||
          url.searchParams.getAll("budget").length !== 1 || url.searchParams.getAll("strategy").length > 1 ||
          (strategy !== null && strategy !== "yes" && strategy !== "no")) return "/inbox";
      return `/size/${group}?budget=${budget}${strategy ? `&strategy=${strategy}` : ""}`;
    } catch {
      return "/inbox";
    }
  }
  if (url.pathname === "/baskets") return url.hash ? `/progress?id=${encodeURIComponent(url.hash.slice(1))}` : "/progress";
  if (url.pathname.startsWith("/catalog/")) return `/market/${url.pathname.slice("/catalog/".length)}`;
  if (url.pathname === "/settlement") {
    const leg = url.searchParams.get("legIndex");
    if (leg) url.searchParams.set("leg", leg);
    url.searchParams.delete("legIndex");
    return `/settle${url.search}`;
  }
  return ["/settle", "/progress", "/positions"].includes(url.pathname) || url.pathname.startsWith("/market/")
    ? `${url.pathname}${url.search}` : "/positions";
}
