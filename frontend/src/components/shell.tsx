"use client";

import Link from "next/link";
import { Journey, type StepId } from "@/components/journey";
import { Logo } from "@/components/logo";
import { useAppWallet } from "@/components/providers";
import { SessionChip } from "@/components/session-chip";

export function Shell({
  current,
  step,
  group,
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
      <header>
        <div className="border-b border-line/80">
          <div className="shell-pad mx-auto flex max-w-6xl flex-wrap items-center gap-x-3 gap-y-2 py-3">
            <Link href="/" className="flex min-w-0 items-center gap-2.5 text-[15px] font-medium" aria-current={current === "Home" ? "page" : undefined}>
              <Logo />
              <span className="truncate">ParityPilot</span>
            </Link>
            <div className="ml-auto flex shrink-0 items-center gap-3 sm:gap-4">
              <SessionChip />
              <Link href="/soon" className={current === "Help" ? "text-sm text-ink" : "text-sm text-muted"} aria-current={current === "Help" ? "page" : undefined}>
                Help
              </Link>
              <p className="font-mono text-[11px] text-muted">
                <span className="sm:hidden">{narrow}</span>
                <span className="hidden sm:inline">{wide}</span>
              </p>
            </div>
          </div>
        </div>
        {step ? <Journey step={step === "start" ? undefined : step} group={group} /> : null}
      </header>
      <main className="shell-pad mx-auto min-w-0 max-w-6xl py-6 pb-[max(1.5rem,env(safe-area-inset-bottom))]">{children}</main>
    </div>
  );
}
