import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { MarketView } from "@/components/market-view";
import { isMarketId, marketIds } from "@/lib/markets";

export function generateStaticParams() {
  return marketIds.map((id) => ({ id }));
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const title = isMarketId(id) ? id[0]!.toUpperCase() + id.slice(1) : "Market";
  return { title: `${title} · ParityPilot prototype` };
}

export default async function MarketPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isMarketId(id)) notFound();
  return <MarketView id={id} />;
}
