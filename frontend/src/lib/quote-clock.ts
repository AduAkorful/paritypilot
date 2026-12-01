"use client";

import { useEffect, useState } from "react";

export function markQuoteExpiry<T extends { validUntilUnix: number }>(data: T): T & { expired: boolean } {
  return { ...data, expired: Date.now() >= data.validUntilUnix * 1000 };
}

/** Becomes true once a quote that was fresh at arrival passes validUntilUnix. */
export function useQuoteClock(validUntilUnix: number | null): boolean {
  const [later, setLater] = useState(false);
  const [seen, setSeen] = useState(validUntilUnix);
  if (seen !== validUntilUnix) {
    setSeen(validUntilUnix);
    setLater(false);
  }
  useEffect(() => {
    if (validUntilUnix === null) return;
    const check = () => { if (Date.now() >= validUntilUnix * 1000) setLater(true); };
    const timer = window.setTimeout(check, Math.max(0, validUntilUnix * 1000 - Date.now()));
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [validUntilUnix]);
  return later;
}
