"use client";

import Link from "next/link";
import type { StepId } from "@/components/journey";
import { Logo } from "@/components/logo";
import { useAppWallet } from "@/components/providers";
import { SessionChip } from "@/components/session-chip";

export function Shell({
  current,
  connection,
  children,
}: {
  current: string;
  step?: StepId | "start";
  group?: { address: string; name: string; budget?: bigint } | null;
  connection?: "current" | "stale" | "unavailable";
  notice?: string;
  children: React.ReactNode;
}) {
  const { networkRefusal } = useAppWallet();
  const narrow = networkRefusal ? "Locked" : connection === "stale" ? "Stale" : connection === "unavailable" ? "Offline" : "Devnet";
  const wide = networkRefusal ? "Network locked" : connection === "stale" ? "Catalog stale" : connection === "unavailable" ? "Catalog unavailable" : "Devnet";
  return (
    <div className="min-h-screen">
      <a href="#main-content" className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:bg-slip focus:p-3">Skip to content</a>
      <header>
        <div className="border-b border-line/80">
          <div className="shell-pad mx-auto flex max-w-6xl flex-wrap items-center gap-x-3 gap-y-2 py-3">
            <Link href={current === "Home" ? "/" : "/scanner"} className="flex min-w-0 items-center gap-2.5 text-[15px] font-medium" aria-label="ParityPilot markets">
              <Logo />
              <span className="truncate">ParityPilot</span>
            </Link>
            <div className="ml-auto flex shrink-0 items-center gap-3 sm:gap-4">
              <SessionChip />
              <p className="font-mono text-[11px] text-muted">
                <span className="sm:hidden">{narrow}</span>
                <span className="hidden sm:inline">{wide}</span>
              </p>
            </div>
          </div>
          <nav aria-label="Main navigation" className="shell-pad mx-auto flex max-w-6xl gap-6 overflow-x-auto text-sm">
            {[["Markets", "/scanner", ["Scanner", "Market", "Size", "Review"]], ["Positions", "/positions", ["Positions", "Activity", "Progress", "Recover", "Settlement"]], ["Alerts", "/inbox", ["Alerts"]], ["Home", "/", ["Home"]], ["Help", "/soon", ["Help"]]].map(([label, href, pages]) => (
              <Link key={label as string} href={href as string} aria-current={(pages as string[]).includes(current) ? "page" : undefined} className="shrink-0 border-b-2 border-transparent py-3 text-muted hover:text-ink aria-[current=page]:border-rule aria-[current=page]:text-ink">{label as string}</Link>
            ))}
          </nav>
        </div>
      </header>
      <main id="main-content" className="shell-pad mx-auto min-w-0 max-w-6xl py-6 pb-[max(1.5rem,env(safe-area-inset-bottom))]">{children}</main>
    </div>
  );
}
