import type { Metadata } from "next";
import { Suspense } from "react";
import { MarketView } from "@/components/market-view";
import { Shell } from "@/components/shell";

export const metadata: Metadata = { title: "Market" };

export default function Page({ params }: { params: Promise<{ group: string }> }) {
  return (
    <Suspense fallback={<Shell current="Market" step="market"><p className="text-sm text-muted">Reading the market.</p></Shell>}>
      <MarketPage params={params} />
    </Suspense>
  );
}

async function MarketPage({ params }: { params: Promise<{ group: string }> }) {
  const { group } = await params;
  return <MarketView group={group} />;
}
