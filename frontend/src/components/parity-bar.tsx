import { signedDriftPpm } from "@paritypilot/domain";

const ONE_PPM = 1_000_000;
// Every bar shares one scale so rows can be compared by eye; 12 points of headroom shows a typical gap past the mark.
const SCALE_PPM = 1_120_000;
// Below this a gap is too thin to draw and reads as "at 100%".
const DRAWN_GAP_PPM = 500;
// Shares of the bar's width: a segment narrower than the first cannot hold its name, narrower than the second not its price too.
const NAME_MIN_SHARE = 0.09;
const PRICE_MIN_SHARE = 0.16;

export type ParityOutcome = { name: string; price: number | null };

function usable(outcomes: readonly ParityOutcome[]): number[] | null {
  if (outcomes.length === 0) return null;
  const prices: number[] = [];
  for (const { price } of outcomes) {
    if (price === null || !Number.isFinite(price) || price < 0 || price > 1) return null;
    prices.push(price);
  }
  return prices;
}

export const outcomeClass = (index: number) => `o${(index % 8) + 1}`;

/** One decimal, e.g. 0.412 → "41.2". Display only. */
export function pricePoints(price: number | null): string {
  return price === null || !Number.isFinite(price) ? "—" : (price * 100).toFixed(1);
}

/**
 * The outcomes' YES prices laid end to end against a fixed 100% mark.
 * Past the mark the overshoot is hatched; short of it the missing stretch is a dashed box.
 * `flat` greys the gap when no basket beats fees, so a hatched gap never implies profit on its own.
 */
export function ParityBar({
  outcomes,
  size = "md",
  labels = false,
  flat = false,
}: {
  outcomes: readonly ParityOutcome[];
  size?: "sm" | "md" | "lg";
  labels?: boolean;
  flat?: boolean;
}) {
  const prices = usable(outcomes);
  const drift = prices ? signedDriftPpm(prices) : 0;
  const total = ONE_PPM + drift;
  const scale = Math.max(SCALE_PPM, total + 20_000);
  const pct = (ppm: number) => `${((ppm / scale) * 100).toFixed(3)}%`;
  const label = prices
    ? `Prices: ${outcomes.map(outcome => `${outcome.name} ${pricePoints(outcome.price)}%`).join(", ")}. They add up to ${(total / 10_000).toFixed(1)}%.`
    : "Prices unavailable. The 100% mark stays in place.";
  return (
    <div className={`pbar pbar-${size}${flat || !prices ? " flat" : ""}`} role="img" aria-label={label}>
      <div className="pbar-track">
        {prices ? prices.map((price, index) => {
          const ppm = Math.round(price * ONE_PPM);
          return (
            <i key={index} className={`seg ${outcomeClass(index)}${index === prices.length - 1 ? " last" : ""}`} style={{ width: pct(ppm) }}>
              {labels && ppm / scale >= NAME_MIN_SHARE ? <span>{outcomes[index]!.name}{ppm / scale >= PRICE_MIN_SHARE ? <> <b>{pricePoints(price)}</b></> : null}</span> : null}
            </i>
          );
        }) : null}
        {prices && drift >= DRAWN_GAP_PPM ? <i className="gap over" style={{ left: pct(ONE_PPM), width: pct(drift) }} /> : null}
        {prices && drift <= -DRAWN_GAP_PPM ? <i className="gap under" style={{ left: pct(total), width: pct(-drift) }} /> : null}
        <b className="mark" style={{ left: pct(ONE_PPM) }}>{size === "lg" ? <em>100%</em> : null}</b>
      </div>
    </div>
  );
}

export function ParityLegend({ outcomes }: { outcomes: readonly ParityOutcome[] }) {
  return (
    <div className="legend">
      {outcomes.map((outcome, index) => (
        <span key={`${outcome.name}-${index}`} className={outcomeClass(index)}><i className="dot" />{outcome.name} <b>{pricePoints(outcome.price)}</b></span>
      ))}
    </div>
  );
}

export type RailStep = { label: string; note?: string; state: "done" | "now" | "stuck" | "todo" };

/** Bought → Result → Paid. `stuck` marks the step that needs the holder's decision. */
export function Rail({ steps, className }: { steps: readonly RailStep[]; className?: string }) {
  return (
    <div className={`rail${className ? ` ${className}` : ""}`} role="list">
      {steps.map(step => (
        <div key={step.label} role="listitem" className={step.state === "todo" ? undefined : step.state === "stuck" ? "now stuck" : step.state} aria-current={step.state === "now" || step.state === "stuck" ? "step" : undefined}>
          {step.label}{step.note ? <small>{step.note}</small> : null}
        </div>
      ))}
    </div>
  );
}
