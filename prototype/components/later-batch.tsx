import { Shell } from "@/components/shell";

export function LaterBatch({
  current,
  batch,
  title,
  detail,
}: {
  current: string;
  batch: string;
  title: string;
  detail: string;
}) {
  return (
    <Shell current={current}>
      <p className="font-mono text-[11px] uppercase tracking-wider text-held">{batch}</p>
      <h1 className="mt-1 text-2xl font-medium">{title}</h1>
      <p className="mt-3 max-w-xl text-sm text-muted">{detail}</p>
    </Shell>
  );
}
