import type { Metadata } from "next";
import { ScannerBoard } from "@/components/scanner-board";

export const metadata: Metadata = {
  title: "Scanner · ParityPilot prototype",
};

export default function ScannerPage() {
  return <ScannerBoard />;
}
