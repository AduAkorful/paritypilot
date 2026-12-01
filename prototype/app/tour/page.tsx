import type { Metadata } from "next";
import { TourView } from "@/components/tour-view";

export const metadata: Metadata = {
  title: "Tour · ParityPilot prototype",
};

export default function TourPage() {
  return <TourView />;
}
