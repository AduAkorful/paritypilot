import type { Metadata } from "next";
import { Suspense } from "react";
import { BasketView } from "@/components/basket-view";
import { Shell } from "@/components/shell";

export const metadata: Metadata = { title: "Basket" };

export default function Page({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<Shell current="Basket"><div className="skel" aria-busy="true"><i style={{ height: 44, maxWidth: 520 }} /><i style={{ maxWidth: 320 }} /></div><p className="sr-only" role="status">Reading the basket.</p></Shell>}>
      <BasketPage params={params} />
    </Suspense>
  );
}

async function BasketPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <BasketView id={id} />;
}
