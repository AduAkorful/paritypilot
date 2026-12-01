const marks = ["size-2 rounded-[1px] bg-ink", "size-2 rounded-full bg-ink", "size-2 rotate-45 rounded-[1px] bg-ink"] as const;

export function OutcomeMark({ index }: { index: number }) {
  return <span className={marks[index] ?? marks[0]} aria-hidden />;
}

export function OutcomeMarks({ names, percents }: { names: string[]; percents: Array<string | null> }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
      {names.map((name, index) => (
        <li key={`${name}-${index}`} className="flex min-w-0 items-center gap-2">
          <OutcomeMark index={index} />
          <span className="truncate">{name}</span>
          {percents[index] ? <span className="font-mono text-muted">{percents[index]}%</span> : null}
        </li>
      ))}
    </ul>
  );
}

export function HundredLine({
  prices,
  muted = false,
  size = "row",
  draw = false,
}: {
  prices: number[] | null;
  muted?: boolean;
  size?: "spark" | "row" | "chart";
  draw?: boolean;
}) {
  const series = prices ?? [];
  const sum = series.reduce((total, price) => total + price, 0);
  const scale = Math.max(sum, 100);
  const notch = (100 / scale) * 100;
  const gap = 0.55;
  const bars: { key: string; left: number; width: number; hatch: boolean }[] = [];
  let cursor = 0;
  series.forEach((price, index) => {
    const start = cursor;
    const end = cursor + (price / scale) * 100;
    cursor = end;
    const solidEnd = Math.min(end, notch);
    const crosses = end > notch + 0.05;
    const solidWidth = crosses ? solidEnd - start : Math.max(solidEnd - start - gap, 0);
    if (solidWidth > 0.2) bars.push({ key: `ink-${index}`, left: start, width: solidWidth, hatch: false });
    if (crosses) bars.push({ key: `hatch-${index}`, left: Math.max(start, notch), width: end - Math.max(start, notch), hatch: true });
  });
  const notchAtEnd = notch >= 99.9;
  const sumLabel = Number.isInteger(sum) ? String(sum) : sum.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
  return (
    <figure className="max-w-full">
      <div
        data-anim={draw ? "line" : undefined}
        className={`relative origin-left overflow-hidden bg-paper ring-1 ring-inset ring-line ${size === "spark" ? "h-2.5 rounded-full" : size === "chart" ? "h-16 rounded-lg" : "h-8 rounded-md"}`}
        role="img"
        aria-label={muted ? "Quote held. The price segments are ghosted and the 100 percent mark stays in place." : sum > 0 ? `YES prices sum to ${sumLabel} percent. The 100 percent mark is fixed.` : "Prices unavailable. The 100 percent mark stays in place."}
      >
        <div className={muted ? "absolute inset-0 opacity-40" : "absolute inset-0"}>
          {bars.map((bar) => (
            <span
              key={bar.key}
              className="absolute inset-y-0"
              style={{
                left: `${bar.left}%`,
                width: `${bar.width}%`,
                backgroundColor: bar.hatch ? undefined : "var(--ink)",
                backgroundImage: bar.hatch ? "repeating-linear-gradient(-45deg, var(--hatch) 0 1px, transparent 1px 4px)" : undefined,
              }}
            />
          ))}
        </div>
        <span className="absolute inset-y-0 z-10 w-0.5 bg-rule" style={notchAtEnd ? { right: 0 } : { left: `${notch}%` }} />
      </div>
      {size === "spark" ? null : (
        <figcaption className="relative mt-1 h-4 font-mono text-[11px] text-muted">
          <span>{muted ? "Sum held" : sum > 0 ? `Sum ${sumLabel}%` : "Sum unavailable"}</span>
          <span className="absolute top-0 text-rule" style={notchAtEnd ? { right: 0 } : { left: `${notch}%`, transform: notch > 88 ? "translateX(-100%)" : "translateX(-50%)" }}>
            100%
          </span>
        </figcaption>
      )}
    </figure>
  );
}
