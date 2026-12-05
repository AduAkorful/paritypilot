import type { Metadata } from "next";
import { OpenPanelFromLink } from "@/components/panel-dialog";

export const metadata: Metadata = { title: "Notifications" };

// Notifications and alert settings are modals now. Old links still work: they open the matching modal over Markets.
export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string | string[]; budget?: string | string[] }> }) {
  const params = await searchParams;
  const budget = typeof params.budget === "string" ? params.budget : null;
  const view = params.tab === "settings" || (params.tab === undefined && budget !== null) ? "settings" : "notices";
  return <OpenPanelFromLink view={view} budget={budget} />;
}
