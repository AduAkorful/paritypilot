import type { Metadata } from "next";
import { ProgressView } from "@/components/progress-view";

export const metadata: Metadata = {
  title: "Legs · ParityPilot prototype",
};

export default function ProgressPage() {
  return <ProgressView />;
}
