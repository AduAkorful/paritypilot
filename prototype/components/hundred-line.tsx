import { outcomes as harbour } from "@/lib/demo";

const marks = {
  square: "size-2 rounded-[1px] bg-ink",
  circle: "size-2 rounded-full bg-ink",
  diamond: "size-2 rotate-45 rounded-[1px] bg-ink",
} as const;

export function OutcomeMarks({ names = harbour.map((item) => item.name) }: { names?: string[] }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
      {harbour.map((item, index) => (
        <li key={item.name} className="flex items-center gap-2">
          <span className={marks[item.mark]} aria-hidden />
          <span>{names[index] ?? item.name}</span>
          <span className="font-mono text-muted">{item.yes}%</span>
        </li>
      ))}
    </ul>
  );
}

export function OutcomeMark({ mark }: { mark: keyof typeof marks }) {
  return <span className={marks[mark]} aria-hidden />;
}

export function HundredLine({
  prices,
  muted = false,
  size = "row",
  draw = false,
}: {
  prices: number[];
  muted?: boolean;
  size?: "spark" | "row" | "chart";
  /** Marks the track so the animatic can draw it. Still frames leave this off. */
  draw?: boolean;
}) {
  const sum = prices.reduce((total, price) => total + price, 0);
  const scale = Math.max(sum, 100);
  const notch = (100 / scale) * 100;
  const gap = 0.55;
  const bars: { key: string; left: number; width: number; hatch: boolean }[] = [];
  let cursor = 0;

  prices.forEach((price, index) => {
    const start = cursor;
    const end = cursor + (price / scale) * 100;
    cursor = end;
    const solidEnd = Math.min(end, notch);
    const crosses = end > notch + 0.05;
    const solidWidth = crosses ? solidEnd - start : Math.max(solidEnd - start - gap, 0);
    if (solidWidth > 0.2) {
      bars.push({ key: `ink-${index}`, left: start, width: solidWidth, hatch: false });
    }
    if (crosses) {
      const hatchStart = Math.max(start, notch);
      bars.push({ key: `hatch-${index}`, left: hatchStart, width: end - hatchStart, hatch: true });
    }
  });

  const notchAtEnd = notch >= 99.9;

  return (
    <figure>
      <div
        data-anim={draw ? "line" : undefined}
        className={`relative origin-left overflow-hidden bg-paper ring-1 ring-inset ring-line ${
          size === "spark" ? "h-2.5 rounded-full" : size === "chart" ? "h-16 rounded-lg" : "h-8 rounded-md"
        }`}
        role="img"
        aria-label={
          muted
            ? "Quote held. The price segments are ghosted and the 100 percent mark stays in place."
            : sum > 0
              ? `YES prices sum to ${sum} percent. The 100 percent mark is fixed. ${sum > 100 ? `Overround is ${sum - 100} percentage points, hatched past the mark.` : sum < 100 ? `The sum is ${100 - sum} points short of the mark.` : "The sum meets the mark."}`
              : "Prices unavailable. The 100 percent mark stays in place."
        }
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
                backgroundImage: bar.hatch
                  ? "repeating-linear-gradient(-45deg, var(--hatch) 0 1px, transparent 1px 4px)"
                  : undefined,
              }}
            />
          ))}
        </div>
        <span
          className="absolute inset-y-0 z-10 w-0.5 bg-rule"
          style={notchAtEnd ? { right: 0 } : { left: `${notch}%` }}
        />
      </div>
      {size === "spark" ? null : (
      <figcaption className="relative mt-1 h-4 font-mono text-[11px] text-muted">
        <span>{muted ? "Sum held" : sum > 0 ? `Sum ${sum}%` : "Sum unavailable"}</span>
        <span
          className="absolute top-0 text-rule"
          style={
            notchAtEnd
              ? { right: 0 }
              : {
                  left: `${notch}%`,
                  transform: notch > 88 ? "translateX(-100%)" : "translateX(-50%)",
                }
          }
        >
          100%
        </span>
      </figcaption>
      )}
    </figure>
  );
}
