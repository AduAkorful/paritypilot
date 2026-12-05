"use client";

export type PerformanceMetricName = "FCP" | "LCP" | "CLS" | "INP" | "TTFB" | "FID" | "API" | "HYDRATION" | "ROUTE_RENDER" | "RENDER" | "JS";
export type PerformanceRoute = "home" | "scanner" | "market" | "size" | "review" | "positions" | "alerts" | "activity" | "progress" | "recover" | "settle" | "quality" | "wallet" | "other";
export type PerformanceApi = "catalog" | "market" | "sizing" | "history" | "past_prices" | "other";

const routes: Array<[RegExp, PerformanceRoute]> = [
  [/^\/$/, "home"], [/^\/scanner\/?$/, "scanner"], [/^\/market\/[^/]+\/?$/, "market"],
  [/^\/size\/[^/]+\/?$/, "size"], [/^\/review\/?$/, "review"], [/^\/positions\/?$/, "positions"],
  [/^\/inbox\/?$/, "alerts"], [/^\/activity\/?$/, "activity"], [/^\/progress\/?$/, "progress"],
  [/^\/recover\/?$/, "recover"], [/^\/settle\/?$/, "settle"], [/^\/quality\/[^/]+\/?$/, "quality"],
  [/^\/wallet\/?$/, "wallet"],
];

export function performanceRoute(pathname = window.location.pathname): PerformanceRoute {
  return routes.find(([pattern]) => pattern.test(pathname))?.[1] ?? "other";
}

export function reportPerformance(name: PerformanceMetricName, value: number, api?: PerformanceApi, bytes?: number, route?: PerformanceRoute): void {
  if (process.env.NODE_ENV !== "production" || !Number.isFinite(value) || value < 0 || value > 120_000 || typeof navigator === "undefined") return;
  const body = JSON.stringify({ name, value: Math.round(value * 100) / 100, route: route ?? performanceRoute(), ...(api ? { api } : {}),
    ...(bytes !== undefined && Number.isSafeInteger(bytes) && bytes >= 0 ? { bytes } : {}) });
  try {
    if (navigator.sendBeacon) navigator.sendBeacon("/api/performance", new Blob([body], { type: "application/json" }));
    else void fetch("/api/performance", { method: "POST", headers: { "content-type": "application/json" }, body, keepalive: true });
  } catch { /* Telemetry must never interrupt the page. */ }
}

export function performanceApi(pathname: string): PerformanceApi {
  if (pathname === "/catalog") return "catalog";
  if (/\/size-(?:analysis|view)$/.test(pathname)) return "sizing";
  if (/\/history$/.test(pathname)) return "history";
  if (/\/last-recorded-prices$/.test(pathname)) return "past_prices";
  if (pathname === "/catalog/stats" || pathname === "/catalog/parity") return "other";
  if (/^\/catalog\/[^/]+$/.test(pathname)) return "market";
  return "other";
}
