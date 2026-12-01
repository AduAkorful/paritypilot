import type { Metadata } from "next";
import { OperatorView } from "@/components/operator-view";

export const metadata: Metadata = {
  title: "Operator · ParityPilot prototype",
};

export default function OperatorPage() {
  return <OperatorView />;
}
