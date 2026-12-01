import type { Metadata } from "next";
import { Suspense } from "react";
import { RecoverView } from "@/components/recover-view";
import { Shell } from "@/components/shell";

export const metadata: Metadata = { title: "Recovery" };

export default function Page() {
  return (
    <Suspense fallback={<Shell current="Positions" step="rehearse"><p className="text-sm text-muted">Reading recovery.</p></Shell>}>
      <RecoverView />
    </Suspense>
  );
}
