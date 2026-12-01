import type { Metadata } from "next";
import { SettleView } from "@/components/settle-view";

export const metadata: Metadata = {
  title: "Settlement · ParityPilot prototype",
};

export default function SettlePage() {
  return <SettleView />;
}
