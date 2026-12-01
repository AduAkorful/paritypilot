import type { Metadata } from "next";
import { ReviewSlip } from "@/components/review-slip";

export const metadata: Metadata = {
  title: "Review · ParityPilot prototype",
};

export default function Review() {
  return <ReviewSlip />;
}
