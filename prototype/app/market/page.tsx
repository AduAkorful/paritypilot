import type { Metadata } from "next";
import { MarketView } from "@/components/market-view";

export const metadata: Metadata = {
  title: "Harbour · ParityPilot prototype",
};

export default function Market() {
  return <MarketView id="harbour" />;
}
