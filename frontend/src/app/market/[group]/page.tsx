import type { Metadata } from "next";
import { Suspense } from "react";
import { MarketView } from "@/components/market-view";
import { Shell } from "@/components/shell";
import { loadInitialMarket } from "@/scanner/server";

export const metadata: Metadata = { title: "Market" };

export const dynamic = "force-dynamic";

export default function Page({ params, searchParams }: { params: Promise<{ group: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  return (
    <Suspense fallback={<Shell current="Market" step="market"><p className="text-sm text-muted">Reading the market.</p></Shell>}>
      <MarketPage params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function MarketPage({ params, searchParams }: { params: Promise<{ group: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { group } = await params;
  const search = await searchParams;
  const initialMarket = await loadInitialMarket(group, search);
  return <MarketView group={group} initialMarket={initialMarket} />;
}
