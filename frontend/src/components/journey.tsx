import Link from "next/link";

export type StepId = "board" | "market" | "size" | "key" | "rehearse" | "basket";

export function Journey({ step, group }: { step?: StepId; group?: { address: string; name: string; budget?: bigint } | null }) {
  const query = group?.budget === undefined ? "" : `?budget=${group.budget}`;
  const marketHref = group ? `/market/${group.address}${query}` : "/scanner";
  const sizeHref = group ? `/size/${group.address}${query}` : "/scanner";
  const reviewHref = group ? `/review?group=${group.address}${group.budget === undefined ? "" : `&budget=${group.budget}`}` : "/review";
  const items: Array<{ id: StepId; label: string; href: string }> = [
    { id: "board", label: "Board", href: "/scanner" },
    { id: "market", label: group?.name ?? "Market", href: marketHref },
    { id: "size", label: "Size", href: sizeHref },
    { id: "key", label: "Key", href: `/wallet?from=${encodeURIComponent(sizeHref)}` },
    { id: "rehearse", label: "Rehearse", href: reviewHref },
    { id: "basket", label: "Basket", href: "/positions" },
  ];
  return (
    <div className="border-b border-line/80">
      <div className="shell-pad mx-auto max-w-6xl py-3">
        <ol className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          {items.map((item, index) => {
            const here = item.id === step;
            return (
              <li key={item.id} className="max-w-full">
                <Link href={item.href} aria-current={here ? "step" : undefined} className={here ? "text-ink" : "text-muted"}>
                  <span className="font-mono text-[11px]">{index + 1}</span>{" "}
                  <span className="inline-block max-w-[9rem] truncate align-bottom sm:max-w-[14rem]">{item.label}</span>
                </Link>
              </li>
            );
          })}
        </ol>
      </div>
    </div>
  );
}
