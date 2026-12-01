import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { SizeView } from "@/components/size-view";
import { isMarketId, marketIds } from "@/lib/markets";

export const metadata: Metadata = {
  title: "Size · ParityPilot prototype",
};

export function generateStaticParams() {
  return marketIds.map((id) => ({ id }));
}

export default async function SizePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isMarketId(id)) notFound();
  return <SizeView id={id} />;
}
