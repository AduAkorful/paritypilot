import type { Metadata } from "next";
import { PositionsView } from "@/components/positions-view";

export const metadata: Metadata = {
  title: "Positions · ParityPilot prototype",
};

export default function Positions() {
  return <PositionsView />;
}
