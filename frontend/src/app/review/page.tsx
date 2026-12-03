import type { Metadata } from "next";
import { Suspense } from "react";
import { ReviewView } from "@/components/review-view";
import { Shell } from "@/components/shell";
import { loadInitialMarket } from "@/scanner/server";

export const metadata: Metadata = { title: "Review basket" };

export const dynamic = "force-dynamic";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const search = await searchParams;
  const group = typeof search.group === "string" ? search.group : "";
  const initialMarket = group ? await loadInitialMarket(group, search) : null;
  return (
    <Suspense fallback={<Shell current="Review" step="rehearse"><p className="text-sm text-muted">Loading basket review.</p></Shell>}>
      <ReviewView initialMarket={initialMarket} />
    </Suspense>
  );
}
