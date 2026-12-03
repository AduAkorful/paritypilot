"use client";

import { useSyncExternalStore } from "react";

export function markQuoteExpiry<T extends { validUntilUnix: number }>(data: T): T & { expired: boolean } {
  return { ...data, expired: Date.now() >= data.validUntilUnix * 1000 };
}

let clockMs = 0;
let timer: number | null = null;
const listeners = new Set<() => void>();

function tick() {
  clockMs = Date.now();
  listeners.forEach(listener => listener());
}

function onVisibilityChange() {
  if (document.visibilityState === "visible") {
    tick();
    if (timer === null && listeners.size > 0) timer = window.setInterval(tick, 1_000);
  } else if (timer !== null) {
    window.clearInterval(timer);
    timer = null;
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1 && typeof window !== "undefined") {
    clockMs = Date.now();
    if (document.visibilityState === "visible") timer = window.setInterval(tick, 1_000);
    window.addEventListener("focus", tick);
    document.addEventListener("visibilitychange", onVisibilityChange);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && typeof window !== "undefined") {
      if (timer !== null) window.clearInterval(timer);
      window.removeEventListener("focus", tick);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      timer = null;
    }
  };
}

function getSnapshot() { return clockMs; }
function getServerSnapshot() { return 0; }

export function useClockMs(): number {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

/** One shared clock updates all visible quote deadlines at one-second precision. */
export function useQuoteClock(validUntilUnix: number | null): boolean {
  const now = useClockMs();
  return validUntilUnix !== null && now > 0 && now >= validUntilUnix * 1000;
}
