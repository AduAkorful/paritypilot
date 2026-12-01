import { SETTLEMENT_MAX_AGE_SECONDS, type TrackedBasketInspection } from "@paritypilot/domain";
import { musdc } from "@/lib/money";
import { useQuoteClock } from "@/lib/quote-clock";

export function ExposureTable({ title, labels, exposure }: {
  title: string; labels: string[];
  exposure?: { remainingCost: { amount: string | bigint } | null;
    worstEstimatedPayout: { amount: string | bigint } | null;
    outcomes: readonly { estimatedPayout: { amount: string | bigint } | null }[] };
}) {
  const amount = (value?: string | bigint) => {
    const formatted = musdc(value);
    return formatted === null ? "Unavailable" : `${formatted} mUSDC`;
  };
  return <section className="mt-4 space-y-1 text-sm">
    <h3 className="font-medium">{title}</h3>
    <p>Collateral spent on these positions {amount(exposure?.remainingCost?.amount)}</p>
    <dl className="space-y-1">
      {labels.map((label, index) => <div key={index} className="flex justify-between gap-3">
        <dt>If {label} wins</dt><dd>{amount(exposure?.outcomes[index]?.estimatedPayout?.amount)}</dd>
      </div>)}
      <div className="flex justify-between gap-3"><dt>Lowest normal payout</dt><dd>{amount(exposure?.worstEstimatedPayout?.amount)}</dd></div>
    </dl>
  </section>;
}

export function RecordedBasketExposure({ position, labels, cancellation }: {
  position: TrackedBasketInspection["position"]; labels: string[]; cancellation?: string;
}) {
  const expired = useQuoteClock(position.observedAtUnix + SETTLEMENT_MAX_AGE_SECONDS);
  return <>
    <ExposureTable title="Current basket exposure" labels={labels} exposure={expired || position.unresolved ? undefined : position.exposure} />
    <p className="mt-2 text-sm text-muted">Cancellation follows the reviewed market rules. {cancellation}</p>
  </>;
}
