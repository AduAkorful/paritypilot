import type { Metadata } from "next";
import { InboxView } from "@/components/inbox-view";
import { Suspense } from "react";

export const metadata: Metadata = { title: "Alerts" };

export default function Page() {
  return <Suspense fallback={<p role="status">Loading alerts.</p>}><InboxView /></Suspense>;
}
