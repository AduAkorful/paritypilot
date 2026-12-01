import type { Metadata } from "next";
import { Suspense } from "react";
import { Shell } from "@/components/shell";
import { SizeView } from "@/components/size-view";

export const metadata: Metadata = { title: "Size" };

export default function Page({ params }: { params: Promise<{ group: string }> }) {
  return (
    <Suspense fallback={<Shell current="Market" step="size"><p className="text-sm text-muted">Reading the size.</p></Shell>}>
      <SizePage params={params} />
    </Suspense>
  );
}

async function SizePage({ params }: { params: Promise<{ group: string }> }) {
  const { group } = await params;
  return <SizeView group={group} />;
}
