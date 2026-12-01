import type { Metadata } from "next";
import { InboxView } from "@/components/inbox-view";

export const metadata: Metadata = { title: "Notices" };

export default function Page() {
  return <InboxView />;
}
