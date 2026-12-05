"use client";

import { useSyncExternalStore } from "react";
import { useLoad } from "@/lib/load";

/**
 * Sample mode shows made-up wallet records so a signed-in page can be looked at without a wallet.
 * It exists only in development builds and only while the address carries `?sample=1`.
 *
 * Each check below spells out `process.env.NODE_ENV === "development"` in place, instead of sharing a constant,
 * because that is the form the bundler removes: production builds then carry neither this branch nor the sample module.
 */
// In-app links change the address without reloading; the Navigation API reports those where the browser has it.
const subscribe = (changed: () => void) => {
  const navigation = (window as { navigation?: EventTarget }).navigation;
  window.addEventListener("popstate", changed);
  navigation?.addEventListener("currententrychange", changed);
  return () => {
    window.removeEventListener("popstate", changed);
    navigation?.removeEventListener("currententrychange", changed);
  };
};
const requested = () => process.env.NODE_ENV === "development" && new URLSearchParams(window.location.search).get("sample") === "1";
const never = () => false;

export function useSampleMode(): boolean {
  return useSyncExternalStore(subscribe, requested, never);
}

/** Stands in for one signed read. */
export async function loadSample<T>(purpose: string, key: string): Promise<T> {
  if (process.env.NODE_ENV === "development") {
    const { sampleFor } = await import("@/lib/sample-data");
    return sampleFor(purpose, key) as T;
  }
  throw new Error("Sample data is only available in development.");
}

/** Names for the sample outcome markets, or null outside sample mode. */
export function useSampleMarketLabels(): Record<string, string> | null {
  const sample = useSampleMode();
  const labels = useLoad(sample ? "sample-market-labels" : null, async (): Promise<Record<string, string>> => {
    if (process.env.NODE_ENV === "development") return (await import("@/lib/sample-data")).sampleMarketLabels();
    return {};
  });
  return labels.phase === "ready" ? labels.data : null;
}
