"use client";

import { useEffect, useRef } from "react";

/** Cancel asynchronous wallet actions when their keyed screen is replaced. */
export function useActionScope() {
  const current = useRef<AbortController | null>(null);
  useEffect(() => () => current.current?.abort(), []);
  return () => {
    current.current?.abort();
    current.current = new AbortController();
    return current.current.signal;
  };
}
