import type { Metadata } from "next";
import { Suspense } from "react";
import { QualityView } from "@/components/quality-view";
import { Shell } from "@/components/shell";

export const metadata: Metadata = { title: "Quality" };

export default function Page({ params }: { params: Promise<{ group: string }> }) {
  return (
    <Suspense fallback={<Shell current="Market" step="market"><p className="text-sm text-muted">Reading the series.</p></Shell>}>
      <QualityPage params={params} />
    </Suspense>
  );
}

async function QualityPage({ params }: { params: Promise<{ group: string }> }) {
  const { group } = await params;
  return <QualityView group={group} />;
}
