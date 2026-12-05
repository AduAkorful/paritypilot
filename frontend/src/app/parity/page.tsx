import type { Metadata } from "next";
import { ParityView } from "@/components/parity-view";
import { loadInitialParity } from "@/scanner/server";

export const metadata: Metadata = { title: "Monitor", description: "How far each listed three-outcome market's YES prices drift from 100%, live and over the last 7 days." };

// Request-time HTML: the report is read beside the page, so the cards arrive filled in instead of after two more round trips.
export const dynamic = "force-dynamic";

export default async function Page() {
  return <ParityView initial={await loadInitialParity()} />;
}
