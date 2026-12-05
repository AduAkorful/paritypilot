import { redirect } from "next/navigation";

type Search = Promise<Record<string, string | string[] | undefined>>;

/** Sizing now happens in the buy ticket on the market page; old links keep their amount and side. */
export default async function Page({ params, searchParams }: { params: Promise<{ group: string }>; searchParams: Search }) {
  const { group } = await params;
  const search = await searchParams;
  const query = new URLSearchParams();
  if (typeof search.budget === "string" && /^\d{1,9}$/.test(search.budget)) query.set("budget", search.budget);
  if (search.strategy === "yes" || search.strategy === "no") query.set("strategy", search.strategy);
  const suffix = query.toString();
  redirect(`/market/${encodeURIComponent(group)}${suffix ? `?${suffix}` : ""}`);
}
