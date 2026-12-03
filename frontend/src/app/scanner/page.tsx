import { Suspense } from "react";
import type { Metadata } from "next";
import { ScannerBoard } from "@/components/scanner-board";
import { initialScannerRequest, loadInitialScannerCatalog } from "@/scanner/server";

export const metadata: Metadata = { title: "Scanner" };

export const dynamic = "force-dynamic";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const search = await searchParams;
  const request = initialScannerRequest(search);
  const initialCatalog = await loadInitialScannerCatalog(search);
  return <Suspense fallback={<p role="status">Reading the catalog.</p>}><ScannerBoard initial={{ key: request.key, data: initialCatalog }} /></Suspense>;
}
