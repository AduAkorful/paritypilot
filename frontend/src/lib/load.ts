"use client";

import { useEffect, useRef, useState } from "react";

/** `refreshError` is set when a refresh failed but the previous data for the same key is still shown. */
export type Load<T> = { phase: "idle" } | { phase: "loading" } | { phase: "error"; message: string } | { phase: "ready"; data: T; refreshError?: string };
export type LoadOptions = { keepDataOnError?: boolean };
export type PollingLoad<T> = { data: T | null; loading: boolean; refreshing: boolean; error: string | null };

export type SeededLoad<T> = { key: string; data: T };

/**
 * Load data for a stable `key`. Changing the key shows a loading state; bumping `refresh` reloads the same key
 * while the previous data stays on screen (stale-while-revalidate).
 */
export function useLoad<T>(key: string | null, load: (signal: AbortSignal) => Promise<T>, refresh = 0, initial?: SeededLoad<T>, options?: LoadOptions): Load<T> {
  const loadRef = useRef(load);
  const keepRef = useRef(options?.keepDataOnError === true);
  const initialForKey = key !== null && initial?.key === key ? initial.data : undefined;
  const seededKey = useRef<string | null>(null);
  const [state, setState] = useState<Load<T>>(key === null ? { phase: "idle" } : initialForKey !== undefined ? { phase: "ready", data: initialForKey } : { phase: "loading" });
  const [seen, setSeen] = useState(key);
  if (seen !== key) {
    setSeen(key);
    const nextSeed = key !== null && initial?.key === key ? initial.data : undefined;
    setState(key === null ? { phase: "idle" } : nextSeed !== undefined ? { phase: "ready", data: nextSeed } : { phase: "loading" });
  }

  useEffect(() => {
    loadRef.current = load;
    keepRef.current = options?.keepDataOnError === true;
  });

  useEffect(() => {
    if (key === null) return;
    if (initial?.key === key && seededKey.current !== key) {
      seededKey.current = key;
      return;
    }
    const ctrl = new AbortController();
    let current = true;
    loadRef.current(ctrl.signal).then(
      (data) => { if (current) setState({ phase: "ready", data }); },
      (error: unknown) => {
        if (!current || ctrl.signal.aborted) return;
        const message = error instanceof Error && error.message ? error.message : "The request failed.";
        setState(previous => keepRef.current && previous.phase === "ready" ? { phase: "ready", data: previous.data, refreshError: message } : { phase: "error", message });
      },
    );
    return () => { current = false; ctrl.abort(); };
  }, [key, refresh, initial?.key, initial?.data]);

  return state;
}

/** Refresh changing market data without blanking the last complete estimate during a request or transient RPC failure. */
export function usePollingLoad<T>(key: string | null, load: (signal: AbortSignal) => Promise<T>, refresh = 0, intervalMs = 2_500, initial?: SeededLoad<T>): PollingLoad<T> {
  const loadRef = useRef(load);
  const seededKey = useRef<string | null>(null);
  const triggerRef = useRef<(() => void) | null>(null);
  const seenRefresh = useRef(refresh);
  const initialForKey = key !== null && initial?.key === key ? initial.data : undefined;
  const [state, setState] = useState<{ key: string | null; value: PollingLoad<T> }>(() => ({
    key, value: { data: initialForKey ?? null, loading: key !== null && initialForKey === undefined, refreshing: false, error: null },
  }));
  if (state.key !== key) {
    const nextSeed = key !== null && initial?.key === key ? initial.data : undefined;
    setState({ key, value: { data: nextSeed ?? null, loading: key !== null && nextSeed === undefined, refreshing: false, error: null } });
  }
  const value = state.key === key ? state.value : { data: initialForKey ?? null, loading: key !== null && initialForKey === undefined, refreshing: false, error: null };

  useEffect(() => { loadRef.current = load; });
  useEffect(() => {
    if (key === null) return;
    const hasSeed = initial?.key === key && seededKey.current !== key;
    if (hasSeed) seededKey.current = key;
    let active = true;
    let inFlight = false;
    let nextAllowedAt = 0;
    let controller: AbortController | null = null;
    const run = (force = false) => {
      if (!active || inFlight || Date.now() < nextAllowedAt || (!force && document.visibilityState !== "visible")) return;
      inFlight = true;
      controller = new AbortController();
      setState(current => current.key === key ? { key, value: { ...current.value, loading: current.value.data === null, refreshing: current.value.data !== null, error: null } } : current);
      loadRef.current(controller.signal).then(data => {
        if (active) setState(current => current.key === key ? { key, value: { data, loading: false, refreshing: false, error: null } } : current);
      }).catch((error: unknown) => {
        if (!active || controller?.signal.aborted) return;
        const message = error instanceof Error && error.message ? error.message : "The request failed.";
        const retryAfterMs = error && typeof error === "object" && "retryAfterMs" in error && typeof error.retryAfterMs === "number"
          ? error.retryAfterMs : 0;
        nextAllowedAt = Math.max(nextAllowedAt, Date.now() + retryAfterMs);
        setState(current => current.key === key ? { key, value: { ...current.value, loading: false, refreshing: false, error: message } } : current);
      }).finally(() => {
        inFlight = false;
        controller = null;
        if (refreshAfterFlight) { refreshAfterFlight = false; run(true); }
      });
    };
    let refreshAfterFlight = false;
    const refresh = () => {
      if (inFlight) { refreshAfterFlight = true; return; }
      run(true);
    };
    triggerRef.current = refresh;
    // Hydrate on mount even when the browser initially reports this tab as hidden.
    // Visibility changes and the timer then keep background polling conservative.
    if (!hasSeed) run(true);
    const timer = window.setInterval(run, intervalMs);
    const onVisibilityChange = () => { if (document.visibilityState === "visible") run(true); };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => { active = false; triggerRef.current = null; window.clearInterval(timer); document.removeEventListener("visibilitychange", onVisibilityChange); controller?.abort(); };
  }, [key, intervalMs, initial?.key, initial?.data]);
  useEffect(() => {
    if (seenRefresh.current === refresh) return;
    seenRefresh.current = refresh;
    triggerRef.current?.();
  }, [refresh]);
  return value;
}
