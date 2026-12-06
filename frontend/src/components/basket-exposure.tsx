import { SETTLEMENT_MAX_AGE_SECONDS, type TrackedBasketInspection } from "@paritypilot/domain";
import { outcomeClass } from "@/components/parity-bar";
import { signedUsdMicro, surplusTone, usdMicro } from "@/lib/money";
import { useQuoteClock } from "@/lib/quote-clock";

type Amount = { amount: string | bigint } | null;

const amount = (value?: string | bigint) => usdMicro(value) ?? "Unavailable";
const toneClass = (value: string | null) => {
  const tone = surplusTone(value);
  return tone === "text-surplus" ? "profit" : tone === "text-short" ? "loss" : "";
};

function Scenarios({ title, labels, spent, outcomes, minimum, results }: {
  title: string; labels: string[]; spent?: Amount; minimum?: Amount;
  outcomes?: readonly { estimatedPayout: Amount }[];
  /** Payout minus cost for each outcome, when the cost basis is known. */
  results?: readonly (Amount | undefined)[];
}) {
  return (
    <section className="bx-exposure">
      <div className="panel-head">
        <h3>{title}</h3>
        <span className="num muted">Spent {amount(spent?.amount)}</span>
      </div>
      <div className="scen">
        {labels.map((label, index) => {
          const result = results?.[index]?.amount;
          const signed = result === undefined ? null : signedUsdMicro(result.toString());
          return (
            <div key={index} className={outcomeClass(index)}>
              <i className="dot" />
              <span>If <b>{label}</b> wins</span>
              <b className="num">
                {amount(outcomes?.[index]?.estimatedPayout?.amount)}
                {signed ? <small className={`bx-result ${toneClass(result!.toString())}`}>{signed}</small> : null}
              </b>
            </div>
          );
        })}
        <div className="bx-minimum">
          <i className="dot" />
          <span><b>Minimum payout</b> if the market resolves normally</span>
          <b className="num">{amount(minimum?.amount)}</b>
        </div>
      </div>
    </section>
  );
}

/** What a set of holdings pays under each outcome. Amounts are estimates from confirmed holdings, never from quotes. */
export function ExposureTable({ title, labels, exposure }: {
  title: string; labels: string[];
  exposure?: { remainingCost: { amount: string | bigint } | null;
    worstEstimatedPayout: { amount: string | bigint } | null;
    outcomes: readonly { estimatedPayout: { amount: string | bigint } | null }[] };
}) {
  return <Scenarios title={title} labels={labels} spent={exposure?.remainingCost} outcomes={exposure?.outcomes} minimum={exposure?.worstEstimatedPayout} />;
}

export function RecordedBasketExposure({ position, labels, cancellation, backing, onRefresh }: {
  position: TrackedBasketInspection["position"]; labels: string[]; cancellation?: string;
  /** The outcome a single-outcome position backs. A basket leaves this out. */
  backing?: string;
  /** Reads the basket again. Holdings are only shown for a short time after they were read. */
  onRefresh?: () => void;
}) {
  const expired = useQuoteClock(position.observedAtUnix + SETTLEMENT_MAX_AGE_SECONDS);
  const exposure = expired || position.unresolved ? undefined : position.exposure;
  const held = position.holdings.filter(holding => {
    const quantity = holding.yesTokens ?? holding.noTokens;
    return quantity !== null && BigInt(quantity.amount) > 0n;
  }).length;
  return (
    <>
      <Scenarios
        title={backing ? "What this position pays" : held === position.holdings.length ? "What this basket pays" : "Where that leaves you"}
        labels={labels}
        spent={exposure?.remainingCost}
        outcomes={exposure?.outcomes}
        minimum={exposure?.worstEstimatedPayout}
        results={exposure?.outcomes.map(outcome => outcome.estimatedCollateralResult ?? undefined)}
      />
      {!exposure && position.unresolved ? <p className="bx-note">A transaction is still being confirmed, so payouts are not shown yet.</p> : null}
      {!exposure && !position.unresolved ? (
        <p className="bx-note">
          Holdings are shown for {SETTLEMENT_MAX_AGE_SECONDS} seconds after they are read, then hidden so an old figure is never taken for a current one.{" "}
          {onRefresh ? <button type="button" className="btn btn-ghost btn-sm" onClick={onRefresh}>Read holdings again</button> : "Reload the page for current holdings."}
        </p>
      ) : null}
      {backing ? <p className="bx-note">This position is paid most if {backing} wins. It is not a basket: if another outcome wins it pays less than it cost.</p>
        : held > 0 && held < position.holdings.length ? <p className="bx-note">With only {held} of the {position.holdings.length} outcomes held this is not a full basket: the result depends on which outcome wins.</p> : null}
      <p className="bx-note">If the market is cancelled, the market&rsquo;s cancellation rules apply instead of these payouts. {cancellation}</p>
    </>
  );
}
