"use client";

import { Shell } from "@/components/shell";
import { usePrototype } from "@/components/prototype-state";

export function InboxView() {
  const { alerts, saveAlertsOff } = usePrototype();
  return (
    <Shell current="Help" step="start">
      <div className="max-w-xl">
        <h1 className="text-4xl font-medium tracking-tight">Winning tokens observed</h1>
        <p className="mt-3 text-sm text-held">Submission is unavailable.</p>
        <p className="mt-6 text-sm leading-6 text-muted">
          Quote expiry is not in this list. This notice stays after the optional alerts are off.
        </p>
        <h2 className="mt-10 text-sm text-muted">Optional alerts</h2>
        <ul className="mt-2">
          <li className="flex justify-between border-t border-line py-3">
            <span>Cutoff</span>
            <span className={alerts.cutoff ? "" : "text-muted"}>{alerts.cutoff ? "On" : "Off"}</span>
          </li>
          <li className="flex justify-between border-t border-line py-3">
            <span>Quality</span>
            <span className={alerts.quality ? "" : "text-muted"}>{alerts.quality ? "On" : "Off"}</span>
          </li>
          <li className="flex justify-between border-t border-line py-3 text-short">
            <span>Suspended</span>
            <span>Stays</span>
          </li>
        </ul>
        <button type="button" className="mt-4 rounded-2xl border border-line px-4 py-3 text-sm" onClick={() => saveAlertsOff()}>
          Save both off
        </button>
      </div>
    </Shell>
  );
}
