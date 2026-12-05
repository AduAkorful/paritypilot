import type { Metadata } from "next";
import { PositionsView } from "@/components/positions-view";

export const metadata: Metadata = { title: "Portfolio" };

export default function Page() {
  return <PositionsView />;
}
