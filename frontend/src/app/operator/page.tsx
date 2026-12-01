import type { Metadata } from "next";
import { OperatorView } from "@/components/operator-view";

export const metadata: Metadata = { title: "Operator" };

export default function Page() {
  return <OperatorView />;
}
