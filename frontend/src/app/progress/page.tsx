import { redirect } from "next/navigation";

// Buying progress now lives on the basket page. Old links keep working.
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { id } = await searchParams;
  redirect(typeof id === "string" && id ? `/basket/${encodeURIComponent(id)}` : "/positions");
}
