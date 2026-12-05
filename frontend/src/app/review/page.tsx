import { redirect } from "next/navigation";

type Search = Promise<Record<string, string | string[] | undefined>>;

/** Review now happens in the buy ticket on the market page; old links keep their market, amount and side. */
export default async function Page({ searchParams }: { searchParams: Search }) {
  const search = await searchParams;
  const group = typeof search.group === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(search.group) ? search.group : null;
  if (!group) redirect("/scanner");
  const query = new URLSearchParams();
  if (typeof search.budget === "string" && /^\d{1,9}$/.test(search.budget)) query.set("budget", search.budget);
  if (search.strategy === "yes" || search.strategy === "no") query.set("strategy", search.strategy);
  const suffix = query.toString();
  redirect(`/market/${group}${suffix ? `?${suffix}` : ""}`);
}
