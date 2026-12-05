import type { Metadata } from "next";
import { Suspense } from "react";
import { MarketView } from "@/components/market-view";
import { Shell } from "@/components/shell";
import { loadInitialMarket, loadInitialSizeView } from "@/scanner/server";

export const metadata: Metadata = { title: "Market" };

export const dynamic = "force-dynamic";

type Search = Promise<Record<string, string | string[] | undefined>>;

export default function Page({ params, searchParams }: { params: Promise<{ group: string }>; searchParams: Search }) {
  return (
    <Suspense fallback={<Shell current="Market"><div className="skel" aria-hidden="true"><i style={{ width: 90 }} /><i style={{ maxWidth: 560, height: 46, marginTop: 16 }} /><i style={{ height: 190, marginTop: 26, borderRadius: 16 }} /></div><p className="sr-only" role="status">Reading the market.</p></Shell>}>
      <MarketPage params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function MarketPage({ params, searchParams }: { params: Promise<{ group: string }>; searchParams: Search }) {
  const { group } = await params;
  const search = await searchParams;
  // The ticket's first quote is read alongside the market, so the page opens with figures already in place.
  const [initialMarket, initialSize] = await Promise.all([loadInitialMarket(group, search), loadInitialSizeView(group, search)]);
  return <MarketView group={group} initialMarket={initialMarket} initialSize={initialSize} />;
}
