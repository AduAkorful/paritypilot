import type { Metadata } from "next";
import { HomeView } from "@/components/home-view";

export const metadata: Metadata = { title: "ParityPilot" };

export default function Page() {
  return <HomeView />;
}
