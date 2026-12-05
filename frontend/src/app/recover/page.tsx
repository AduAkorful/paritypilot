import { redirect } from "next/navigation";

// Selling back now lives on the basket page. Old links keep working and open that option.
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { id } = await searchParams;
  redirect(typeof id === "string" && id ? `/basket/${encodeURIComponent(id)}#sell-back` : "/positions");
}
