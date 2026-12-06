"use client";

import Link from "next/link";
import { useState, useSyncExternalStore } from "react";
import type { CreatorRecord, OutcomeChoiceView } from "@paritypilot/domain";
import { WalletDialogButton } from "@/components/wallet-dialog";
import { autopilotStore } from "@/lib/autopilot";
import { creatorHasSettled, creatorLine } from "@/lib/creator";
import { creatorAllowsFill, currentPricePpm, limitFromCents, limitOrderProblem, limitOrderStore, matchLimitOrder } from "@/lib/limit-orders";
import { usdMicro } from "@/lib/money";
import { centsLabel } from "@/lib/outcome";

const centsText = (ppm: bigint) => (Number(ppm) / 10_000).toFixed(1);

/**
 * Places a limit order on one outcome: buy it once each $1.00 of payout costs no more than the limit. The order
 * is watched from this browser and filled by the Guest wallet, which signs inside the page.
 */
export function LimitOrderForm({ group, marketName, endUnix, leg, label, outcomes, amount, choice, comparedMicro, directAllowed, creator, guestKey, connected }: {
  group: string; marketName: string; endUnix: number; leg: number; label: string; outcomes: number;
  /** The amount at risk chosen on the ticket; prices are read at it. */
  amount: bigint; choice: OutcomeChoiceView | null; comparedMicro: bigint | null; directAllowed: boolean;
  /** How the market's creator has handled results so far, when it was read. */
  creator: CreatorRecord | undefined;
  guestKey: string | null; connected: boolean;
}) {
  const orders = useSyncExternalStore(limitOrderStore.subscribe, limitOrderStore.snapshot, limitOrderStore.serverSnapshot).orders;
  const mine = guestKey ? orders.filter(order => order.wallet === guestKey) : [];
  const here = mine.filter(order => order.groupAddress === group && order.leg === leg && (order.status === "open" || order.status === "filling"));
  const now = currentPricePpm(choice ?? undefined, directAllowed);
  const [text, setText] = useState<string | null>(null);
  const [accepted, setAccepted] = useState(false);
  const [settledOnly, setSettledOnly] = useState(false);
  // Until a price is typed, suggest a little under the current one.
  const suggested = now !== null ? centsText((now * 95n) / 100n) : "";
  const value = text ?? suggested;
  const limit = limitFromCents(value);
  const problem = limitOrderProblem({
    limitPricePpm: limit, atRiskMicro: amount, maxAtRiskMicro: comparedMicro !== null && comparedMicro < amount ? comparedMicro : amount,
    openOrders: mine.filter(order => order.status === "open").length,
  });
  const creatorOk = creatorAllowsFill({ settledCreatorOnly: settledOnly }, creator);
  const match = limit !== null && choice !== null ? matchLimitOrder({ leg, limitPricePpm: limit.toString(), atRiskMicro: amount.toString() }, choice, directAllowed) : null;
  // Backing an outcome through the others costs more up front than the amount at risk; the wallet must hold it when the price is reached.
  const upFront = match?.route === "indirect" ? BigInt(match.view.spendMicro) : choice?.cheaper === "indirect" && choice.indirect.available ? BigInt(choice.indirect.spendMicro) : null;
  const fillsNow = match !== null && creatorOk;
  const canPlace = guestKey !== null && problem === null && accepted;
  const place = () => {
    if (!canPlace || limit === null || !guestKey) return;
    limitOrderStore.place({ wallet: guestKey, groupAddress: group, marketName, leg, label, limitPricePpm: limit.toString(), atRiskMicro: amount.toString(), endUnix, ...(settledOnly ? { settledCreatorOnly: true } : {}) });
    autopilotStore.log("order", `Placed a limit order: back ${label} on ${marketName} when $1.00 of payout costs ${centsLabel(limit.toString())} or less, with ${usdMicro(amount)} at risk${settledOnly ? ", and only once the creator has named a result before" : ""}.`);
    setText(null);
    setAccepted(false);
    setSettledOnly(false);
  };

  return (
    <div className="lo">
      <div className="amount lo-price">
        <label htmlFor="lo-limit"><span>Buy when $1.00 of payout costs</span><span>{now !== null ? `Now ${centsLabel(now.toString())}` : "No price now"}</span></label>
        <div className="amount-row">
          <input id="lo-limit" inputMode="decimal" autoComplete="off" placeholder="0.0" value={value} aria-invalid={value !== "" && limit === null ? true : undefined}
            aria-describedby="lo-help" onChange={event => setText(event.target.value)} />
          <span aria-hidden="true">¢</span>
        </div>
      </div>
      <p id="lo-help" className="mt-fine">{limit === null ? "A price in cents, such as 42.5. It is the cost of each $1.00 you are paid if this outcome wins, after fees and the price your own buy moves."
        : <>When {label} can be backed for <b className="num">{centsLabel(limit.toString())}</b> or less per $1.00 of payout, ParityPilot buys it by the cheaper way, with {usdMicro(amount)} at risk. At that price, a win makes about <b className="num">{usdMicro((amount * 1_000_000n) / limit - amount)}</b>.</>}</p>
      {upFront !== null && upFront > amount ? <p className="mt-fine">If it fills by buying NO on {outcomes === 2 ? "the other outcome" : "the others"}, the wallet pays more than that up front: about <b className="num">{usdMicro(upFront)}</b> at today&rsquo;s prices. Most of it comes back whichever outcome wins; {usdMicro(amount)} is what you lose if {label} does not.</p> : null}
      {fillsNow ? <p className="mt-note mt-alt" role="status">The price is already at or under this limit, so the order would fill within a few seconds of being placed.</p> : null}
      {match !== null && !creatorOk ? <p className="mt-note mt-alt" role="status">The price is already at or under this limit, but the order would wait: this creator has named no result yet.</p> : null}

      {here.length ? <ul className="lo-open" aria-label={`Your open orders on ${label}`}>
        {here.map(order => <li key={order.id}>
          <span><b className="num">{centsLabel(order.limitPricePpm)}</b> or less · {usdMicro(order.atRiskMicro)} at risk{order.settledCreatorOnly ? " · settled creator only" : ""}{order.status === "filling" ? " · buying now" : ""}</span>
          {order.status === "open" ? <button type="button" className="pp-link" onClick={() => limitOrderStore.cancel(order.id)}>Cancel</button> : null}
        </li>)}
      </ul> : null}

      {!connected ? <>
        <WalletDialogButton className="btn btn-buy" next={`/market/${group}?back=${leg}`}>Connect wallet to place an order</WalletDialogButton>
        <p className="assure">A limit order is filled by the Guest wallet, which signs inside this page. Devnet test funds only.</p>
      </> : guestKey === null ? <p className="mt-note" role="status">Limit orders need the Guest wallet, which signs inside this page.</p> : <>
        <label className="mt-ack lo-cond">
          <input type="checkbox" checked={settledOnly} onChange={event => setSettledOnly(event.target.checked)} />
          <span>Only fill if the creator has named a result before. The creator alone decides who wins. {creatorLine(creator) ?? "This creator's record could not be read"}{creatorHasSettled(creator) ? "." : ", so this order would wait until they do."}</span>
        </label>
        <label className="mt-ack warn">
          <input type="checkbox" checked={accepted} onChange={event => setAccepted(event.target.checked)} />
          <span>Placing this order approves the buy when the price is reached, without asking again. It may buy YES on {label}, which pays {usdMicro(0n)} if the market is cancelled, or NO on {outcomes === 2 ? "the other outcome" : "the other outcomes as separate trades; if one of those does not go through, I hold only some of them"}.</span>
        </label>
        <button type="button" className="btn btn-buy mt-buy" disabled={!canPlace} onClick={place}>Place limit order</button>
        {problem && value !== "" ? <div className="mt-checks" role="status"><p>{problem}</p></div> : null}
        <p className="assure">Orders are watched while ParityPilot is open in this browser, and stay saved here when you close it. Nothing is held or sent until the price is reached. <Link href="/autopilot#orders" className="pp-link">See all orders</Link></p>
      </>}
    </div>
  );
}
