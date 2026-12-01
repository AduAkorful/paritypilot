import type { Metadata } from "next";
import { WalletView } from "@/components/wallet-view";
import { safeFrom } from "@/lib/markets";

export const metadata: Metadata = {
  title: "Wallet · ParityPilot prototype",
};

export default async function WalletPage({ searchParams }: { searchParams: Promise<{ from?: string }> }) {
  const { from } = await searchParams;
  return <WalletView from={safeFrom(from)} />;
}
