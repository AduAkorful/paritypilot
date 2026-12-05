import type { Metadata } from "next";
import { Suspense } from "react";
import { QualityView } from "@/components/quality-view";
import { Shell } from "@/components/shell";

export const metadata: Metadata = { title: "Price record" };

export default function Page({ params }: { params: Promise<{ group: string }> }) {
  return (
    <Suspense fallback={<Shell current="Market"><div className="skel" aria-hidden="true"><i style={{ maxWidth: 520, height: 46 }} /><i style={{ height: 190, marginTop: 26, borderRadius: 16 }} /></div><p className="sr-only" role="status">Reading the price record.</p></Shell>}>
      <QualityPage params={params} />
    </Suspense>
  );
}

async function QualityPage({ params }: { params: Promise<{ group: string }> }) {
  const { group } = await params;
  return <QualityView group={group} />;
}
