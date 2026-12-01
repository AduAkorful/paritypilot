import type { Metadata } from "next";
import { Suspense } from "react";
import { ReviewView } from "@/components/review-view";
import { Shell } from "@/components/shell";

export const metadata: Metadata = { title: "Rehearse" };

export default function Page() {
  return (
    <Suspense fallback={<Shell current="Review" step="rehearse"><p className="text-sm text-muted">Reading the rehearsal.</p></Shell>}>
      <ReviewView />
    </Suspense>
  );
}
