import type { Metadata } from "next";
import { Suspense } from "react";
import { ProgressView } from "@/components/progress-view";
import { Shell } from "@/components/shell";

export const metadata: Metadata = { title: "Progress" };

export default function Page() {
  return (
    <Suspense fallback={<Shell current="Review" step="rehearse"><p className="text-sm text-muted">Reading the basket.</p></Shell>}>
      <ProgressView />
    </Suspense>
  );
}
