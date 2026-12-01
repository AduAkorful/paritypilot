"use client";

import { useEffect, useRef, useState } from "react";

export type Load<T> = { phase: "idle" } | { phase: "loading" } | { phase: "error"; message: string } | { phase: "ready"; data: T };

export function useLoad<T>(key: string | null, load: (signal: AbortSignal) => Promise<T>): Load<T> {
  const loadRef = useRef(load);
  const [state, setState] = useState<Load<T>>(key === null ? { phase: "idle" } : { phase: "loading" });
  const [seen, setSeen] = useState(key);
  if (seen !== key) {
    setSeen(key);
    setState(key === null ? { phase: "idle" } : { phase: "loading" });
  }

  useEffect(() => {
    loadRef.current = load;
  });

  useEffect(() => {
    if (key === null) return;
    const ctrl = new AbortController();
    let current = true;
    loadRef.current(ctrl.signal).then(
      (data) => { if (current) setState({ phase: "ready", data }); },
      (error: unknown) => {
        if (!current || ctrl.signal.aborted) return;
        setState({ phase: "error", message: error instanceof Error && error.message ? error.message : "The request failed." });
      },
    );
    return () => { current = false; ctrl.abort(); };
  }, [key]);

  return state;
}
