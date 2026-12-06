import { Suspense } from "react";
import type { Metadata } from "next";
import { ScannerBoard } from "@/components/scanner-board";
import { initialScannerRequest, loadInitialScannerCatalog } from "@/scanner/server";

export const metadata: Metadata = { title: "Markets", description: "Multi-outcome markets on Solana Devnet, ranked by the minimum profit a basket returns at your amount." };

export const dynamic = "force-dynamic";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const search = await searchParams;
  const request = initialScannerRequest(search);
  const initialCatalog = await loadInitialScannerCatalog(search);
  return (
    <Suspense fallback={<main className="page" aria-busy="true"><p role="status" className="muted">Reading markets…</p></main>}>
      <ScannerBoard initial={{ key: request.key, data: initialCatalog }} />
    </Suspense>
  );
}
