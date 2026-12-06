import type { Metadata } from "next";
import { HomeView } from "@/components/home-view";

export const metadata: Metadata = {
  title: "ParityPilot",
  description: "Back one outcome by the cheaper of two ways, or buy every outcome as one basket, and see your minimum payout before you approve. PREDICT markets on Solana Devnet. Test funds only.",
};

// The HTML stays independent of market and backend APIs; the live top-market card makes one
// client request after hydration. Request-time HTML lets Next attach the per-request CSP nonce.
export const dynamic = "force-dynamic";

export default function Page() {
  return <HomeView />;
}
