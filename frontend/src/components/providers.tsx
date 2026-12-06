"use client";

import { useWallet } from "@/wallet/use-wallet";
import { AutopilotEngine } from "@/components/autopilot-engine";
import { PerformanceMonitor } from "@/components/performance-monitor";
import { WalletContext } from "@/components/wallet-context";
import { PanelDialogProvider } from "@/components/panel-dialog";
import { WalletDialogProvider } from "@/components/wallet-dialog";

export { useAppWallet } from "@/components/wallet-context";

export function AppProviders({ children }: { children: React.ReactNode }) {
  // useWallet memoizes its view, so the context value only changes when wallet state does.
  const wallet = useWallet();
  return <WalletContext.Provider value={wallet}><WalletDialogProvider><PanelDialogProvider><PerformanceMonitor /><AutopilotEngine />{children}</PanelDialogProvider></WalletDialogProvider></WalletContext.Provider>;
}
