import type { Metadata } from "next";
import { InboxView } from "@/components/inbox-view";

export const metadata: Metadata = { title: "Alerts" };

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string | string[]; budget?: string | string[] }> }) {
  const params = await searchParams;
  const tab = params.tab === "settings" ? "settings" : "notices";
  const budget = typeof params.budget === "string" ? params.budget : null;
  return <InboxView initialTab={tab} requestedBudget={budget} />;
}
