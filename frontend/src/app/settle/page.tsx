import type { Metadata } from "next";
import { Suspense } from "react";
import { SettleView } from "@/components/settle-view";
import { Shell } from "@/components/shell";

export const metadata: Metadata = { title: "Settlement" };

export default function Page() {
  return (
    <Suspense fallback={<Shell current="Positions" step="basket"><p className="text-sm text-muted">Reading settlement.</p></Shell>}>
      <SettleView />
    </Suspense>
  );
}
