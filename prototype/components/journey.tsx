import Link from "next/link";

export const trail = [
  { id: "board", label: "Board", href: "/scanner" },
  { id: "harbour", label: "Harbour", href: "/market/harbour" },
  { id: "size", label: "Size", href: "/size/harbour" },
  { id: "key", label: "Key", href: "/wallet?from=/size/harbour" },
  { id: "rehearse", label: "Rehearse", href: "/review" },
  { id: "basket", label: "Basket", href: "/positions" },
] as const;

export type StepId = (typeof trail)[number]["id"];

export function Journey({ step }: { step?: StepId | "start" }) {
  return (
    <div className="border-b border-line/80">
      <div className="mx-auto max-w-6xl px-5 py-3">
        <ol className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          {trail.map((item, index) => {
            const here = item.id === step;
            return (
              <li key={item.id}>
                <Link href={item.href} aria-current={here ? "step" : undefined} className={here ? "text-ink" : "text-muted"}>
                  <span className="font-mono text-[11px]">{index + 1}</span> {item.label}
                </Link>
              </li>
            );
          })}
        </ol>
      </div>
    </div>
  );
}
