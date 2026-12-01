import { Suspense } from "react";
import type { Metadata } from "next";
import { ScannerBoard } from "@/components/scanner-board";

export const metadata: Metadata = { title: "ParityPilot" };

export default function Page() {
  return <Suspense fallback={<p role="status">Reading the catalog.</p>}><ScannerBoard /></Suspense>;
}
