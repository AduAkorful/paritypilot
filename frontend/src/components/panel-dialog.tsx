"use client";

import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import { AlertSettingsPanel, NoticesPanel } from "@/components/inbox-view";
import { ThemeChoice } from "@/components/theme-toggle";

type PanelView = "notices" | "settings";
type Panels = { openNotices: () => void; openSettings: (budget?: string | null) => void };
const PanelContext = createContext<Panels | null>(null);

export function usePanels(): Panels {
  const context = useContext(PanelContext);
  if (!context) throw new Error("Panel dialog provider is missing.");
  return context;
}

/** One native modal for notifications and settings; the header buttons and "alert me" links open it. */
export function PanelDialogProvider({ children }: { children: React.ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  // Nothing is rendered or read from the backend until a panel is opened, and it is dropped again on close.
  const [view, setView] = useState<PanelView | null>(null);
  const [generation, setGeneration] = useState(0);
  const [budget, setBudget] = useState<string | null>(null);
  const show = useCallback((next: PanelView, nextBudget: string | null = null) => {
    setView(next);
    setBudget(nextBudget);
    setGeneration(value => value + 1);
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, []);
  const close = useCallback(() => dialog.current?.close(), []);
  const value = useMemo<Panels>(() => ({
    openNotices: () => show("notices"),
    openSettings: (nextBudget = null) => show("settings", nextBudget),
  }), [show]);
  const title = useId();
  return <PanelContext.Provider value={value}>
    {children}
    <dialog ref={dialog} aria-labelledby={title} className="card ac-dialog ac-panel" onClose={() => setView(null)} onClick={event => {
      if (event.target === event.currentTarget) {
        const bounds = event.currentTarget.getBoundingClientRect();
        if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) close();
      }
    }}>
      {view ? <>
        <header className="ac-panel-head">
          <h2 id={title} className="ac-dialog-title">{view === "notices" ? "Notifications" : "Settings"}</h2>
          <button type="button" aria-label={view === "notices" ? "Close notifications" : "Close settings"} className="ac-x" onClick={close}><span aria-hidden="true">✕</span></button>
        </header>
        <div className="ac-panel-body">
          {view === "notices"
            ? <NoticesPanel key={generation} onOpenSettings={() => show("settings")} onNavigate={close} />
            : <>
              <section className="ac-appearance" aria-labelledby={`${title}-appearance`}>
                <h3 id={`${title}-appearance`} className="ac-group">Appearance</h3>
                <div className="rule">
                  <div><b id={`${title}-theme`}>Theme</b><small>System follows your device.</small></div>
                  <ThemeChoice labelledBy={`${title}-theme`} />
                </div>
              </section>
              <h3 className="ac-group">Alerts</h3>
              <AlertSettingsPanel key={generation} requestedBudget={budget} onDraftBudget={setBudget} />
            </>}
        </div>
      </> : null}
    </dialog>
  </PanelContext.Provider>;
}

const iconProps = { width: 18, height: 18, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.9, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true } as const;

export function NotificationsButton() {
  const { openNotices } = usePanels();
  return <button type="button" className="icon-btn" aria-label="Notifications" aria-haspopup="dialog" onClick={openNotices}>
    <svg {...iconProps}><path d="M6 8a6 6 0 1 1 12 0c0 7 3 8 3 8H3s3-1 3-8" /><path d="M10 20a2 2 0 0 0 4 0" /></svg>
  </button>;
}

export function SettingsButton() {
  const { openSettings } = usePanels();
  return <button type="button" className="icon-btn" aria-label="Settings" aria-haspopup="dialog" onClick={() => openSettings()}>
    <svg {...iconProps}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></svg>
  </button>;
}

/** Opens alert settings with this basket amount filled in as a draft rule. */
export function AlertMeButton({ budget, className, children }: { budget: string; className?: string; children: React.ReactNode }) {
  const { openSettings } = usePanels();
  return <button type="button" className={className} aria-haspopup="dialog" onClick={() => openSettings(budget)}>{children}</button>;
}

/** Old links to the alerts page land here: the matching modal opens over Markets. */
export function OpenPanelFromLink({ view, budget }: { view: PanelView; budget: string | null }) {
  const { openNotices, openSettings } = usePanels();
  const router = useRouter();
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    if (view === "settings") openSettings(budget);
    else openNotices();
    router.replace("/scanner");
  }, [view, budget, openNotices, openSettings, router]);
  return null;
}
