"use client";

import Link from "next/link";
import { useSyncExternalStore } from "react";
import { BrandMark } from "@/components/brand-mark";
import { autopilotStore } from "@/lib/autopilot";
import { NotificationsButton, SettingsButton } from "@/components/panel-dialog";
import { useAppWallet } from "@/components/providers";
import { SessionChip } from "@/components/session-chip";
import { ThemeToggle } from "@/components/theme-toggle";
import { WalletDialogButton } from "@/components/wallet-dialog";

const navigation = [
  { label: "Markets", href: "/scanner", pages: ["Scanner", "Market"], icon: <path d="M4 7h16M4 12h11M4 17h14" /> },
  { label: "Monitor", href: "/parity", pages: ["Parity"], icon: <path d="M3 12h4l3-7 4 14 3-7h4" /> },
  { label: "Portfolio", href: "/positions", pages: ["Positions", "Basket"], icon: <><rect x="3" y="6" width="18" height="14" rx="3" /><path d="M8 6V4h8v2" /></> },
  { label: "Auto-pilot", href: "/autopilot", pages: ["Autopilot"], icon: <><circle cx="12" cy="12" r="8" /><path d="M12 8v4l3 2" /></> },
];

export type ShellConnection = "current" | "stale" | "unavailable" | "closed";

const connectionNote: Record<ShellConnection, string> = {
  current: "test funds",
  stale: "prices delayed",
  unavailable: "prices unavailable",
  closed: "trading closed",
};

export function Shell({
  current,
  connection = "current",
  children,
}: {
  current: string;
  connection?: ShellConnection;
  children: React.ReactNode;
}) {
  const { networkRefusal, session } = useAppWallet();
  const wrongNetwork = session?.connectionState === "wrong_network";
  const autopilot = useSyncExternalStore(autopilotStore.subscribe, autopilotStore.snapshot, autopilotStore.serverSnapshot);

  return (
    <div className="min-h-screen">
      <a href="#main-content" className="sr-only focus:not-sr-only focus:absolute focus:z-[90] focus:bg-slip focus:p-3">Skip to content</a>
      <div className="app-top">
        <header className="top">
          <div className="top-in">
            <Link href="/" className="brand" aria-label="ParityPilot home">
              <BrandMark />
              <span>ParityPilot</span>
            </Link>
            <nav className="nav" aria-label="Main">
              {navigation.map(({ label, href, pages }) => (
                <Link key={label} href={href} aria-current={pages.includes(current) ? "page" : undefined}>{label}</Link>
              ))}
            </nav>
            <div className="top-right">
              {autopilot.on ? <Link href="/autopilot" className="ap-pill"><i aria-hidden="true" />Auto-pilot {autopilot.running ? "buying" : "on"}</Link> : null}
              <span className="net" data-state={connection}>Devnet · {connectionNote[connection]}</span>
              <ThemeToggle />
              <NotificationsButton />
              <SettingsButton />
              <SessionChip />
            </div>
          </div>
        </header>
        <p className="net-strip" data-state={connection}>Solana Devnet · {connectionNote[connection]}</p>
        {networkRefusal || wrongNetwork ? (
          <div className="net-warning" role="status">
            <p>{wrongNetwork
              ? `${session?.walletName ?? "Your wallet"} is on a network other than Solana Devnet. Switch it to Devnet to sign or see balances.`
              : `ParityPilot only runs on Solana Devnet with test funds. ${networkRefusal}`}</p>
            <WalletDialogButton className="btn btn-sm btn-ghost">{wrongNetwork ? "Switch to Devnet" : "Open wallet"}</WalletDialogButton>
          </div>
        ) : null}
      </div>
      <main id="main-content" data-page={current.toLowerCase()} className="page">
        {children}
      </main>
      <footer className="foot">
        <span>ParityPilot · Solana Devnet · test funds only, nothing here is real money</span>
        <nav aria-label="More links"><Link href="/#how-it-works">How it works</Link><Link href="/parity">Monitor</Link><ThemeToggle variant="text" /></nav>
      </footer>
      <nav className="tabbar" aria-label="Main, mobile">
        {navigation.map(({ label, href, pages, icon }) => (
          <Link key={label} href={href} aria-current={pages.includes(current) ? "page" : undefined}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{icon}</svg>
            {label}
          </Link>
        ))}
      </nav>
    </div>
  );
}
