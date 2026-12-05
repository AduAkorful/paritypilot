import type { Metadata } from "next";
import { Suspense } from "react";
import { SettleView } from "@/components/settle-view";
import { Shell } from "@/components/shell";

export const metadata: Metadata = { title: "Collect payout" };

export default function Page() {
  return (
    <Suspense fallback={<Shell current="Basket"><div className="skel" aria-busy="true"><i style={{ height: 44, maxWidth: 520 }} /><i style={{ maxWidth: 320 }} /></div><p className="sr-only" role="status">Reading settlement.</p></Shell>}>
      <SettleView />
    </Suspense>
  );
}
