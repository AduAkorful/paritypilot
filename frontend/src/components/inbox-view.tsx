"use client";

import Link from "next/link";
import { useState } from "react";
import type { AlertSettings } from "@paritypilot/domain";
import { Shell } from "@/components/shell";
import { useLiveWallet } from "@/lib/live-session";
import { backendUrl } from "@/lib/backend";
import { usePurpose } from "@/lib/purpose";
import { useActionScope } from "@/lib/action-scope";
import { acknowledgeInboxItems, readAlertPreferences, readWalletInbox, saveAlertPreferences } from "@/wallet/inbox-client";

export function InboxView() {
  const { wallet } = useLiveWallet();
  return <InboxSession key={`${wallet.session?.kind}:${wallet.session?.publicKey}`} />;
}

function InboxSession() {
  const { wallet, matches } = useLiveWallet();
  const beginAction = useActionScope();
  const [cursor, setCursor] = useState<string>();
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const configured = backendUrl();
  const inbox = usePurpose("notifications", `inbox:${cursor ?? ""}:${revision}`, session => readWalletInbox(session, cursor));
  const alerts = usePurpose("alerts", "alerts", (session) => readAlertPreferences(session));
  const [draft, setDraft] = useState<AlertSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const settings = draft ?? (alerts.state.phase === "ready" ? alerts.state.data : null);
  const save = async () => {
    if (!settings || !configured.ok || !wallet.session || busy) return;
    const signal = beginAction();
    setBusy(true);
    const publicKey = wallet.session.publicKey;
    const kind = wallet.session.kind;
    try {
      const saved = await saveAlertPreferences({
        backend: configured.origin, wallet: publicKey, signal,
        isCurrent: matches(publicKey, kind),
        sign: wallet.signAlertSettingsMessage,
      }, settings);
      setDraft({ cutoffAlerts: saved.cutoffAlerts, qualityAlerts: saved.qualityAlerts });
      setError(null);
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
        isCurrent: matches(publicKey, kind), sign: wallet.signNotificationMessage,
      }, [id]);
      setRevision(value => value + 1);
    } catch (cause) {
      if (!signal.aborted) setError(cause instanceof Error ? cause.message : "The notice could not be marked read.");
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  };
  const page = inbox.state.phase === "ready" ? inbox.state.data : null;
  return (
    <Shell current="Help" step="start">
      <div className="max-w-3xl">
        <h1 className="text-4xl font-medium tracking-tight">Notices</h1>
        {inbox.message ? <p className="mt-3 text-sm text-muted">{inbox.message}</p> : null}
        {inbox.message === "This read needs your signature." ? <button type="button" className="mt-4 rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper" onClick={() => { inbox.signIn(); alerts.signIn(); }}>Sign the notice reads</button> : null}
        {inbox.state.phase === "ready" && inbox.state.data.notifications.length === 0 ? <p className="mt-6 text-sm text-muted">The inbox is empty.</p> : null}
        {page ? <p className="mt-4 text-sm">{page.unread} unread</p> : null}
        {inbox.state.phase === "ready" ? (
          <ul className="mt-6">
            {inbox.state.data.notifications.map((item) => (
              <li key={item.id} className="border-t border-line py-4">
                <p className={item.severity === "critical" ? "text-short" : ""}>{item.title}</p>
                <p className="mt-1 text-sm text-muted">{item.message}</p>
                <Link href={noticeDestination(item.href)} className="mr-4 text-sm text-rule">Open notice</Link>
                {!item.readAt ? <button type="button" disabled={busy} className="text-sm text-rule" onClick={() => void acknowledge(item.id)}>Mark read</button> : null}
              </li>
            ))}
          </ul>
        ) : null}
        {page?.nextCursor ? <button type="button" className="mt-4 text-sm text-rule" onClick={() => setCursor(page.nextCursor ?? undefined)}>Older notices</button> : null}
        {cursor ? <button type="button" className="ml-4 text-sm text-rule" onClick={() => setCursor(undefined)}>Newest notices</button> : null}
        {settings ? (
          <fieldset className="mt-8 space-y-3 text-sm">
            <legend className="text-base font-medium">Optional notices</legend>
            <label className="flex items-center gap-3"><input type="checkbox" checked={settings.cutoffAlerts} onChange={(event) => setDraft({ ...settings, cutoffAlerts: event.target.checked })} /> Cutoff</label>
            <label className="flex items-center gap-3"><input type="checkbox" checked={settings.qualityAlerts} onChange={(event) => setDraft({ ...settings, qualityAlerts: event.target.checked })} /> Quality</label>
            <button type="button" className="rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper" disabled={busy} onClick={() => void save()}>Save preferences</button>
          </fieldset>
        ) : null}
        {error ? <p className="mt-3 text-sm text-held">{error}</p> : null}
        {inbox.state.phase === "error" ? <p className="mt-3 text-sm text-held">{inbox.state.message}</p> : null}
      </div>
    </Shell>
  );
}

function noticeDestination(href: string) {
  const base = "https://paritypilot.invalid";
  const url = new URL(href, base);
  if (url.origin !== base) return "/positions";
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
