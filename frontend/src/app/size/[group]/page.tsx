import type { Metadata } from "next";
import { Suspense } from "react";
import { Shell } from "@/components/shell";
import { SizeView } from "@/components/size-view";
import { loadInitialSizeView } from "@/scanner/server";

export const metadata: Metadata = { title: "Size" };

export const dynamic = "force-dynamic";

export default function Page({ params, searchParams }: { params: Promise<{ group: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  return (
    <Suspense fallback={<Shell current="Market" step="size"><p className="text-sm text-muted">Reading the size.</p></Shell>}>
      <SizePage params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function SizePage({ params, searchParams }: { params: Promise<{ group: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { group } = await params;
  const search = await searchParams;
  const initial = await loadInitialSizeView(group, search);
  return <SizeView group={group} initial={initial} />;
}
