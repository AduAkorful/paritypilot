"use client";

import { usePathname } from "next/navigation";
import { useReportWebVitals } from "next/web-vitals";
import { useEffect, useRef } from "react";
import { performanceRoute, reportPerformance } from "@/lib/performance";

export function PerformanceMonitor() {
  const pathname = usePathname();
  const seenScripts = useRef(new WeakSet<PerformanceResourceTiming>());
  const lastPath = useRef(pathname);
  const initialRoute = useRef(performanceRoute(pathname ?? "/"));
  const navigation = useRef<{ pathname: string; startedAt: number } | null>(null);
  const hydrationReported = useRef(false);
  useReportWebVitals(metric => {
    const name = metric.name === "Next.js-hydration" ? "HYDRATION"
      : metric.name === "Next.js-route-change-to-render" ? "ROUTE_RENDER"
      : metric.name === "Next.js-render" ? "RENDER"
      : metric.name;
    if (["FCP", "LCP", "CLS", "INP", "TTFB", "FID", "HYDRATION", "ROUTE_RENDER", "RENDER"].includes(name)) {
      const documentMetric = ["FCP", "LCP", "TTFB", "FID"].includes(name);
      reportPerformance(name as Parameters<typeof reportPerformance>[0], metric.value, undefined, undefined,
        documentMetric ? initialRoute.current : performanceRoute(pathname ?? "/"));
    }
  });
  useEffect(() => {
    if (hydrationReported.current) return;
    hydrationReported.current = true;
    const navigationTiming = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    if (navigationTiming && navigationTiming.responseStart > 0) {
      reportPerformance("HYDRATION", Math.max(0, performance.now() - navigationTiming.responseStart));
    }
  }, []);
  useEffect(() => {
    const startForLink = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest("a[href]");
      if (!(anchor instanceof HTMLAnchorElement) || anchor.target || anchor.hasAttribute("download")) return;
      const destination = new URL(anchor.href, window.location.href);
      if (destination.origin !== window.location.origin || destination.pathname === lastPath.current) return;
      navigation.current = { pathname: destination.pathname, startedAt: performance.now() };
    };
    const startForHistory = () => {
      navigation.current = { pathname: window.location.pathname, startedAt: performance.now() };
    };
    document.addEventListener("click", startForLink, true);
    window.addEventListener("popstate", startForHistory);
    return () => {
      document.removeEventListener("click", startForLink, true);
      window.removeEventListener("popstate", startForHistory);
    };
  }, []);
  useEffect(() => {
    if (!pathname) return;
    if (lastPath.current !== pathname) {
      const started = navigation.current;
      if (started && (started.pathname === pathname || started.pathname === window.location.pathname)) {
        reportPerformance("ROUTE_RENDER", Math.max(0, performance.now() - started.startedAt));
      }
      navigation.current = null;
      lastPath.current = pathname;
    }
  }, [pathname]);
  useEffect(() => {
    const reportScripts = () => {
      let duration = 0;
      let bytes = 0;
      let count = 0;
      for (const resource of performance.getEntriesByType("resource") as PerformanceResourceTiming[]) {
        if (resource.initiatorType !== "script" || !resource.name.includes("/_next/static/") || seenScripts.current.has(resource)) continue;
        seenScripts.current.add(resource);
        duration += resource.duration;
        bytes += resource.transferSize;
        count += 1;
      }
      if (count > 0) reportPerformance("JS", duration, undefined, bytes);
    };
    reportScripts();
    const frame = requestAnimationFrame(reportScripts);
    return () => cancelAnimationFrame(frame);
  }, [pathname]);
  return null;
}
