import type { Metadata } from "next";
import { AutopilotView } from "@/components/autopilot-view";

export const metadata: Metadata = { title: "Auto-pilot", description: "Buys a qualifying basket for you while this tab is open, within the limits you set. Solana Devnet with test USDC." };

export default function Page() {
  return <AutopilotView />;
}
