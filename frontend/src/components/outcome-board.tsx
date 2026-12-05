"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { OutcomeRoute, OutcomeRouteView } from "@paritypilot/domain";
import { outcomeClass } from "@/components/parity-bar";
import { backendUrl } from "@/lib/backend";
import { listenForMarketChanges } from "@/lib/live-events";
import { usePollingLoad } from "@/lib/load";
import { usdMicro } from "@/lib/money";
import { centsLabel } from "@/lib/outcome";
import { readOutcomeBoard } from "@/scanner/client";

const AT_RISK_MICRO = 5_000_000n;
type Available = Extract<OutcomeRouteView, { available: true }>;
const usable = (route: OutcomeRouteView): route is Available => route.available;
const price = (route: OutcomeRouteView) => usable(route) && route.effectivePricePpm ? Number(route.effectivePricePpm) : null;

/**
 * Every outcome on every trading market, with the price of each way to back it. Where the three YES prices add
 * up to more than 100%, buying NO on the other two is the cheaper way; the widest difference is listed first.
 */
export function OutcomeBoard({ search }: { search: string }) {
  const configured = backendUrl();
  const [nonce, setNonce] = useState(0);
  const board = usePollingLoad(configured.ok ? "outcome-board" : null, signal => {
    if (!configured.ok) return Promise.reject(new Error(configured.reason));
    return readOutcomeBoard({ backend: configured.origin, amountMicro: AT_RISK_MICRO, signal });
  }, nonce, 15_000);
  useEffect(() => listenForMarketChanges(() => setNonce(value => value + 1)), []);

  const term = search.trim().toLowerCase();
  const rows = (board.data?.markets ?? []).flatMap(market => market.outcomes.flatMap(choice => {
    const direct = price(choice.direct), indirect = price(choice.indirect);
    const best: OutcomeRoute | null = choice.cheaper ?? (direct !== null ? "direct" : indirect !== null ? "indirect" : null);
    if (best === null) return [];
    if (term && !`${market.name} ${choice.label}`.toLowerCase().includes(term)) return [];
    // How much less each $1 of extra payout costs by the cheaper way, in millionths of a dollar.
    const saving = direct !== null && indirect !== null ? Math.abs(direct - indirect) : 0;
    return [{ market, choice, direct, indirect, best, saving }];
  })).sort((left, right) => right.saving - left.saving || left.market.name.localeCompare(right.market.name) || left.choice.leg - right.choice.leg);

  if (!board.data) {
    return board.error
      ? <div className="card empty" role="status"><h3>Outcome prices are unavailable</h3><p>{board.error} Retrying automatically.</p></div>
      : <div className="mlist ha-loading" role="status" aria-label="Reading outcome prices">{[0, 1, 2].map(index => <div key={index} className="card ha-skel-row skel" aria-hidden="true"><i style={{ maxWidth: 260 }} /><i style={{ height: 10 }} /></div>)}</div>;
  }
  if (rows.length === 0) {
    return <div className="card empty" role="status"><h3>{term ? "No outcomes match this search" : "No outcome can be priced right now"}</h3><p>{term ? "Change the search to see other outcomes." : "Outcomes appear here while their market is trading and has current prices."}</p></div>;
  }
  return (
    <div className="ob">
      <p className="ob-lede">The price of each $1 you would gain if the outcome wins, for {usdMicro(AT_RISK_MICRO)} at risk, after fees and price impact. The widest difference between the two ways is first.</p>
      <div className="ob-head" aria-hidden="true"><span>Outcome</span><span>Buy YES</span><span>Buy NO on the others</span><span>Cheaper way</span><span /></div>
      <ul className="mlist">
        {rows.map(({ market, choice, direct, indirect, best }) => {
          const advantage = choice.cheaper && choice.advantageMicro && BigInt(choice.advantageMicro) > 0n ? choice.advantageMicro : null;
          return (
            <li key={`${market.groupAddress}:${choice.leg}`}>
              <Link className="card ob-row" href={`/market/${market.groupAddress}?back=${choice.leg}`} aria-label={`Back ${choice.label} on ${market.name}`}>
                <span className={`ob-name ${outcomeClass(choice.leg)}`}><i className="dot" /><span><b>{choice.label}</b><small>{market.name}</small></span></span>
                <span className={`ob-price${best === "direct" ? " win" : ""}`} data-label="Buy YES"><b className="fig">{centsLabel(direct?.toString()) ?? "—"}</b></span>
                <span className={`ob-price${best === "indirect" ? " win" : ""}`} data-label="Buy NO on the others"><b className="fig">{centsLabel(indirect?.toString()) ?? "—"}</b></span>
                <span className="ob-why">{advantage
                  ? <><b>{best === "indirect" ? "NO on the others" : "YES"}</b><small>pays {usdMicro(((BigInt(advantage) + 5_000n) / 10_000n) * 10_000n)} more if it wins</small></>
                  : <><b>{best === "indirect" ? "NO on the others" : "YES"}</b><small>the only way priced now</small></>}</span>
                <span className="go" aria-hidden="true">→</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
