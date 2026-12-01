import type { Metadata } from "next";
import { InboxView } from "@/components/inbox-view";

export const metadata: Metadata = {
  title: "Inbox · ParityPilot prototype",
};

export default function InboxPage() {
  return <InboxView />;
}
